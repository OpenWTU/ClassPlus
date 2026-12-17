/**
 * 同一逻辑文件的串行队列（进程内 + 可选 PostgreSQL 租约锁）。
 *
 * 上传 complete、归档写入、编辑锁都要按「班级 + 空间 + 路径」互斥，
 * 否则两个写入方会基于同一份旧版本复制历史、覆盖 live 对象，导致
 * file_version 与对象内容错位。原先锁只存在于 FileService，归档服务
 * 另走一套写路径，仍然能并发插入；这里提到模块级共享。
 *
 * 进程内队列只能覆盖单实例。调用方传入 `db` 时再叠加 database lease
 * （`file_path_lock` 表）：跨实例互斥、进程崩溃后租约到期自动失效。
 * 获取顺序固定（key 排序），不会形成环等待；等待超时报 409 file_busy。
 */
import { createHash, randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';

const tails = new Map<string, Promise<void>>();

export interface PathLockDb {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
}

export interface DistributedLockOptions {
  /** 传入 PrismaService 时启用跨实例租约锁；不传仅进程内互斥（单测/脚本） */
  db?: PathLockDb;
  /** 租约时长，默认 10 分钟（远大于单次上传/归档） */
  ttlMs?: number;
  /** 等待其它实例释放的最长时间，默认 30 秒 */
  waitMs?: number;
}

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_WAIT_MS = 30_000;

export function filePathLockKey(classCode: string, space: string, relPath: string): string {
  // 进程内 Map 与 PostgreSQL 租约共用同一个键。PostgreSQL TEXT 不接受 NUL 字节，
  // 因此数据库键必须是无 NUL 的定长编码；JSON.stringify 同时避免三元组拼接歧义。
  return createHash('sha256')
    .update(JSON.stringify([classCode, space, relPath]))
    .digest('hex');
}

export async function withFilePathLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  tails.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

/** 相对路径的祖先链（含自身），从顶层到叶子。 */
export function pathWithAncestors(relPath: string): string[] {
  const segments = relPath.split('/').filter(Boolean);
  const out: string[] = [];
  let acc = '';
  for (const segment of segments) {
    acc = acc ? `${acc}/${segment}` : segment;
    out.push(acc);
  }
  return out;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function acquireLease(
  db: PathLockDb,
  key: string,
  owner: string,
  ttlMs: number,
  deadline: number,
): Promise<void> {
  for (;;) {
    // INSERT ... ON CONFLICT DO UPDATE ... WHERE 让「抢占过期租约」在一条语句内原子完成
    const rows = await db.$queryRawUnsafe<Array<{ lock_key: string }>>(
      `INSERT INTO "file_path_lock" ("lock_key", "owner", "expires_at", "created_at")
       VALUES ($1, $2, now() + ($3::bigint * interval '1 millisecond'), now())
       ON CONFLICT ("lock_key") DO UPDATE
         SET "owner" = EXCLUDED."owner",
             "expires_at" = EXCLUDED."expires_at",
             "created_at" = EXCLUDED."created_at"
         WHERE "file_path_lock"."expires_at" <= now()
            OR "file_path_lock"."owner" = EXCLUDED."owner"
       RETURNING "lock_key"`,
      key,
      owner,
      ttlMs,
    );
    if (rows.length > 0) return;
    if (Date.now() > deadline) {
      throw new ConflictException({ code: 'file_busy', message: '文件正在被其他操作处理，请稍后重试' });
    }
    await sleep(20 + Math.floor(Math.random() * 30));
  }
}

async function releaseLease(db: PathLockDb, key: string, owner: string): Promise<void> {
  await db.$executeRawUnsafe(
    'DELETE FROM "file_path_lock" WHERE "lock_key" = $1 AND "owner" = $2',
    key,
    owner,
  ).catch(() => undefined);
}

async function renewLeases(
  db: PathLockDb,
  keys: readonly string[],
  owner: string,
  ttlMs: number,
): Promise<void> {
  if (keys.length === 0) return;
  await db.$executeRawUnsafe(
    `UPDATE "file_path_lock"
        SET "expires_at" = now() + ($1::bigint * interval '1 millisecond')
      WHERE "owner" = $2
        AND "lock_key" IN (SELECT jsonb_array_elements_text($3::jsonb))`,
    ttlMs,
    owner,
    JSON.stringify(keys),
  );
}

/**
 * 按「路径 + 全部祖先」加锁（固定字典序嵌套获取，不会死锁）。
 *
 * 写路径（上传 complete / 归档 / mkdir / 编辑锁）锁住文件自身的祖先链，
 * 目录软删锁住目标目录（同样会带上其祖先），两者因此在目标目录这一点上相交：
 * 删除目录与写其下任何文件互斥，不会出现「删除已提交、随后写入又 upsert
 * 把 deletedAt 清空」的复活。
 */
export async function withFilePathLocks<T>(
  classCode: string,
  space: string,
  relPaths: readonly string[],
  fn: () => Promise<T>,
  options: DistributedLockOptions = {},
): Promise<T> {
  const keys = Array.from(
    new Set(
      relPaths
        .flatMap((rel) => pathWithAncestors(rel))
        .map((rel) => filePathLockKey(classCode, space, rel)),
    ),
  ).sort();
  const run = async (index: number): Promise<T> => {
    if (index >= keys.length) {
      if (!options.db) return fn();
      const db = options.db;
      const owner = randomUUID();
      const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
      const deadline = Date.now() + (options.waitMs ?? DEFAULT_WAIT_MS);
      const acquired: string[] = [];
      let renewTimer: ReturnType<typeof setInterval> | null = null;
      let renewInFlight: Promise<void> | null = null;
      try {
        for (const key of keys) {
          await acquireLease(db, key, owner, ttlMs, deadline);
          acquired.push(key);
        }
        // 租约 TTL 固定 10 分钟，但大文件 WOPAN 上传 / 流式写 / 归档可能超过它。
        // 在持锁期间按 TTL/3 续期，且只续自己 owner 的 key；单次失败不中断业务。
        const renewEvery = Math.max(50, Math.floor(ttlMs / 3));
        renewTimer = setInterval(() => {
          if (renewInFlight) return;
          renewInFlight = renewLeases(db, acquired, owner, ttlMs)
            .catch(() => undefined)
            .finally(() => {
              renewInFlight = null;
            });
        }, renewEvery);
        if (renewTimer && typeof renewTimer.unref === 'function') renewTimer.unref();
        return await fn();
      } finally {
        if (renewTimer) clearInterval(renewTimer);
        if (renewInFlight) await renewInFlight;
        for (const key of acquired.reverse()) await releaseLease(db, key, owner);
      }
    }
    return withFilePathLock(keys[index], () => run(index + 1));
  };
  return run(0);
}
