import { Injectable, Logger, Optional } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from './redis.service';

export function buildLockKey(name: string): string {
  const normalized = name.trim().replace(/[^a-zA-Z0-9:_-]/g, '_');
  return `cp:lock:${normalized || 'default'}`;
}

/**
 * 分布式互斥锁服务（主要用于多实例部署下的 `@Cron` 定时任务防重复执行）。
 *
 * 锁层级自动降级：
 * 1. 若配置了 `REDIS_URL`：使用 Redis `SET key token NX PX ttlMs` + Lua 原子释放；
 * 2. 若未配置 Redis 但有 PostgreSQL：使用 `pg_try_advisory_lock(hashtext($1))` 咨询锁；
 * 3. 若两者均不可用（如纯函数单测）：使用进程内防重入集合兜底。
 */
@Injectable()
export class DistributedLockService {
  private readonly log = new Logger(DistributedLockService.name);
  private readonly localInFlight = new Set<string>();

  constructor(
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  async runExclusive<T>(
    name: string,
    ttlMs: number,
    task: () => Promise<T>,
  ): Promise<{ acquired: boolean; result?: T }> {
    const key = buildLockKey(name);

    // 1. 进程内防重入保护（单机慢任务防重叠）
    if (this.localInFlight.has(key)) {
      return { acquired: false };
    }
    this.localInFlight.add(key);

    try {
      // 2. 优先使用 Redis 租约锁
      if (this.redis?.enabled) {
        const token = randomBytes(12).toString('hex');
        const ok = await this.redis.acquireLock(key, token, ttlMs);
        if (!ok) return { acquired: false };
        try {
          const result = await task();
          return { acquired: true, result };
        } finally {
          await this.redis.releaseLock(key, token);
        }
      }

      // 3. 回退 PostgreSQL 咨询锁
      //    ⚠️ 必须用事务级 `pg_try_advisory_xact_lock` 并在**同一个交互事务连接**上持锁：
      //    会话级 `pg_try_advisory_lock` 绑定连接，而 Prisma 的每次 `$queryRawUnsafe`
      //    都可能落到池里不同连接 —— 释放可能打空、锁泄漏在池连接上，后续 Cron 永远抢不到。
      //    事务级锁随事务提交/回滚自动释放（进程崩溃也会随连接断开释放），不会泄漏。
      if (this.prisma && typeof this.prisma.$transaction === 'function' && typeof this.prisma.$queryRawUnsafe === 'function') {
        let acquired = false;
        const timeoutMs = Math.max(30_000, ttlMs + 15_000);
        try {
          return await this.prisma.$transaction(
            async (tx) => {
              const rows = await tx.$queryRawUnsafe<Array<{ locked: boolean }>>(
                'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked',
                key,
              );
              acquired = Boolean(rows?.[0]?.locked);
              if (!acquired) return { acquired: false };
              const result = await task();
              return { acquired: true, result };
            },
            { maxWait: 10_000, timeout: timeoutMs },
          );
        } catch (err) {
          // 已拿到锁后抛错（任务异常/事务提交失败）必须原样抛出，不能二次执行任务
          if (acquired) throw err;
          this.log.warn(`PG 咨询锁获取异常 (${key})，降级直接执行: ${(err as Error).message}`);
          const result = await task();
          return { acquired: true, result };
        }
      }

      // 4. 纯单测或无外部存储兜底
      const result = await task();
      return { acquired: true, result };
    } finally {
      this.localInFlight.delete(key);
    }
  }
}
