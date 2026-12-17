import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Prisma } from '@classplus/db';
import type { AuthContext, FileSpace } from '@classplus/shared';
import { roleRank } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from './storage.service';
import { WopanClient } from './wopan.client';
import {
  accessRank,
  assertUploadId,
  basenameOf,
  guessMime,
  isInlineSafe,
  joinRel,
  normalizeRelPath,
  parentOf,
  requireWrite,
  requireReadContent,
  resolveAccess,
} from './file.policy';
import { loadAclMap, matchAcl, resolveAccessWithAcl } from './file.acl';
import { pathWithAncestors, withFilePathLocks } from './file-lock';
import type { FileTarget, ListQuery, UploadInitInput } from './file.schemas';

/** 单文件上限 2 GiB（对齐 drive MAX_DOC_SIZE） */
const MAX_OBJECT_BYTES = 2 * 1024 * 1024 * 1024;
const MIN_CHUNK = 256 * 1024;
const MAX_CHUNK = 16 * 1024 * 1024;
/** 单片硬上限（控制器读原始 body 时复用） */
export const MAX_CHUNK_BYTES = MAX_CHUNK;
/** 上传会话 TTL：24h 未 complete 视为过期 */
const SESSION_TTL_MS = 24 * 3600 * 1000;
/** 编辑锁默认 TTL：30 分钟（drive §2 是 30min TTL / 30s 心跳） */
const LOCK_TTL_MS = 30 * 60 * 1000;

const UPLOAD_ROOT = path.join(os.tmpdir(), 'classplus-uploads');

/**
 * 文档类扩展名：这些走「本地 + 云盘」双备，而不是只留云盘。
 * 覆盖 Office 三件套、WPS 三件套、纯文本与 PDF、以及文档转换常见格式。
 */
const DOCUMENT_EXTS = new Set([
  'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx', 'pptm',
  'txt', 'pdf', 'csv', 'md', 'rtf',
  'odt', 'ods', 'odp', 'wps', 'et', 'dps',
  'pages', 'numbers', 'key',
]);

export function isDocumentLike(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return false;
  return DOCUMENT_EXTS.has(fileName.slice(dot + 1).toLowerCase());
}

export interface FileItem {
  id: string | null;
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mime: string | null;
  updatedAt: string | null;
  lockedBy: string | null;
  /** 条目所有者学号（后端合成目录为 null），前端据此展示/门控 */
  ownerSno: string | null;
  /** 服务端按当前用户与子树归属算出的可删除判定，前端只用它门控按钮 */
  canDelete: boolean;
  /**
   * 当前版本号。>1 说明这个路径被重复上传过、旧版还留在 file_version 里。
   * 列表带上它，前端才能只在「有多版」的文件上显示版本入口，而不是每个文件都挂一个。
   */
  currentVer: number;
}

export interface ListResult {
  classCode: string;
  space: FileSpace;
  path: string;
  items: FileItem[];
  /**
   * 当前用户能否看这些文件的内容（下载/预览/版本）。
   * 班务区对同学为 false —— 文件名可见，内容不可见，前端据此隐藏下载按钮。
   */
  canReadContent: boolean;
}

export interface InitUploadResult {
  uploadId: string;
  chunkSize: number;
  total: number;
  received: number[];
  classCode: string;
  space: FileSpace;
  path: string;
}

export interface CompleteResult {
  id: string;
  path: string;
  size: number;
  sha256: string;
  version: number;
}

@Injectable()
export class FileService {
  private readonly logger = new Logger('FileService');
  /**
   * 同一 uploadId 的并发 complete 合并成一次执行。
   *
   * 移动端超时重试会重复 POST complete：两个请求都读到同一个 session，
   * 就会各写一版（甚至互相删掉对方刚上传的 live 对象）。
   * 单进程部署（见 DownloadTicketService 的说明）下用 Promise 合并即可。
   */
  private readonly completing = new Map<
    string,
    { owner: string; promise: Promise<CompleteResult> }
  >();
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly wopan: WopanClient,
  ) {}

  // =====================================================================
  // 列目录
  // =====================================================================

  async list(ctx: AuthContext, q: ListQuery): Promise<ListResult> {
    this.storage.assertAvailable();
    const access = await resolveAccessWithAcl(this.prisma, ctx, q.classCode, q.space, normalizeRelPath(q.path));
    if (!access.canRead) throw new ForbiddenException({ code: 'forbidden', message: '无权访问' });

    let prefix = normalizeRelPath(q.path);
    if (q.space === 'personal' && !prefix) prefix = ctx.user.sno;

    const rows = await this.prisma.fileObject.findMany({
      where: {
        classCode: q.classCode,
        space: q.space,
        deletedAt: null,
        ...(prefix ? { path: { startsWith: `${prefix}/` } } : {}),
      },
      orderBy: { path: 'asc' },
    });

    const map = new Map<string, FileItem>();
    for (const row of rows) {
      const rel = prefix ? row.path.slice(prefix.length + 1) : row.path;
      if (!rel) continue;
      const cut = rel.indexOf('/');
      if (cut === -1) {
        map.set(rel, {
          id: String(row.id),
          name: row.name,
          path: row.path,
          isDir: row.isDir,
          size: Number(row.size),
          mime: row.mime,
          updatedAt: row.updatedAt.toISOString(),
          lockedBy: null,
          ownerSno: row.ownerSno,
          canDelete: false,
          currentVer: row.currentVer,
        });
      } else {
        // rel 还有 '/' → 中间层目录，合成一条 isDir 子项（若已有真实目录行则不覆盖）
        const dirName = rel.slice(0, cut);
        if (!map.has(dirName)) {
          map.set(dirName, {
            id: null,
            name: dirName,
            path: joinRel(prefix, dirName),
            isDir: true,
            size: 0,
            mime: null,
            updatedAt: null,
            lockedBy: null,
            ownerSno: null,
            canDelete: false,
            currentVer: 0,
          });
        }
      }
    }

    const fileIds = [...map.values()].filter((i) => !i.isDir && i.id).map((i) => BigInt(i.id as string));
    if (fileIds.length) {
      const locks = await this.prisma.fileLock.findMany({
        where: { fileId: { in: fileIds }, expiresAt: { gt: new Date() } },
      });
      const byFile = new Map(locks.map((l) => [String(l.fileId), l.holderSno]));
      for (const item of map.values()) {
        if (item.id && !item.isDir) item.lockedBy = byFile.get(item.id) ?? null;
      }
    }

    const items = [...map.values()].sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    /**
     * 把「设为 officer-only 的子文件夹」从列表里滤掉。
     *
     * `officer-only` 的文案是「同学完全看不到这个文件夹」，但上面只对当前 prefix
     * 求了一次 canRead —— 父目录里那些受限子项仍会作为一行出现，点进去才 403。
     * 一次查出本空间全部 ACL 在内存里按祖先匹配，避免每个子项一次查询。
     */
    let visible = items;
    if (!access.canManageOthers && access.role !== 'class_admin') {
      const aclList = await loadAclMap(this.prisma, q.classCode, q.space);
      if (aclList.length > 0) {
        visible = items.filter((item) => matchAcl(aclList, item.path) !== 'officer-only');
      }
    }

    /**
     * 按条目计算可删除性（与 softDelete 的判定同源）：
     *   · 必须有写权限；
     *   · 公共空间非班委只能删除整棵子树都属于当前用户的条目（含合成目录）；
     *   · 班务/个人空间有写权限即可。
     */
    if (q.space === 'public' && !access.canManageOthers) {
      // 一次遍历累加每个祖先路径的子树节点数与归属，避免每个条目再扫描全部 rows。
      const subtree = new Map<string, { count: number; owned: boolean }>();
      for (const r of rows) {
        const ownerOk = r.ownerSno === ctx.user.sno;
        for (const p of pathWithAncestors(r.path)) {
          const cur = subtree.get(p);
          if (cur) {
            cur.count += 1;
            cur.owned = cur.owned && ownerOk;
          } else {
            subtree.set(p, { count: 1, owned: ownerOk });
          }
        }
      }
      for (const item of visible) {
        const stat = subtree.get(item.path);
        item.canDelete = access.canWrite && !!stat && stat.owned;
      }
    } else {
      for (const item of visible) item.canDelete = access.canWrite;
    }

    return {
      classCode: q.classCode,
      space: q.space,
      path: prefix,
      items: visible,
      canReadContent: access.canReadContent,
    };
  }

  // =====================================================================
  // 分片上传：init / chunk / complete / abort / status
  // =====================================================================

  private uploadDir(uploadId: string): string {
    const safe = assertUploadId(uploadId);
    return path.join(UPLOAD_ROOT, safe);
  }

  private chunkPath(uploadId: string, index: number): string {
    if (!Number.isInteger(index) || index < 0) {
      throw new BadRequestException({ code: 'bad_index', message: '分片序号非法' });
    }
    return path.join(this.uploadDir(uploadId), String(index));
  }

  private chunkCount(totalSize: number, chunkSize: number): number {
    return Math.max(1, Math.ceil(totalSize / chunkSize));
  }

  private async loadSession(ctx: AuthContext, uploadId: string) {
    assertUploadId(uploadId);
    const session = await this.prisma.uploadSession.findUnique({ where: { uploadId } });
    if (!session) {
      throw new NotFoundException({ code: 'upload_not_found', message: '上传任务不存在或已过期' });
    }
    if (session.createdBy !== ctx.user.sno) {
      throw new ForbiddenException({ code: 'upload_owner', message: '不能操作他人的上传任务' });
    }
    if (session.expiresAt.getTime() < Date.now()) {
      await this.dropSession(uploadId);
      throw new NotFoundException({ code: 'upload_expired', message: '上传任务已过期，请重新发起' });
    }
    return session;
  }

  private async receivedIndices(uploadId: string): Promise<number[]> {
    try {
      const names = await fsp.readdir(this.uploadDir(uploadId));
      return names
        .filter((n) => /^\d{1,7}$/.test(n))
        .map((n) => Number(n))
        .sort((a, b) => a - b);
    } catch {
      return [];
    }
  }

  private async dropSession(uploadId: string): Promise<void> {
    await fsp.rm(this.uploadDir(uploadId), { recursive: true, force: true }).catch(() => undefined);
    await this.prisma.uploadSession.deleteMany({ where: { uploadId } }).catch(() => undefined);
  }

  /** 顺手清掉过期会话（best-effort，不阻塞请求、不影响结果） */
  private sweepExpired(): void {
    void (async () => {
      try {
        const stale = await this.prisma.uploadSession.findMany({
          where: { expiresAt: { lt: new Date(Date.now() - SESSION_TTL_MS) } },
          select: { uploadId: true },
          take: 20,
        });
        for (const s of stale) await this.dropSession(s.uploadId);
      } catch {
        /* ignore */
      }
    })();
  }

  async initUpload(ctx: AuthContext, input: UploadInitInput): Promise<InitUploadResult> {
    this.storage.assertAvailable();
    const rel = normalizeRelPath(input.path);
    const access = await resolveAccessWithAcl(this.prisma, ctx, input.classCode, input.space, rel);
    requireWrite(access, input.space);
    if (!rel) throw new BadRequestException({ code: 'bad_path', message: '缺少目标路径' });
    if (rel.endsWith('/')) throw new BadRequestException({ code: 'bad_path', message: '目标必须是文件路径' });

    if (!Number.isFinite(input.size) || input.size <= 0) {
      throw new BadRequestException({ code: 'bad_size', message: '文件大小必须大于 0' });
    }
    if (input.size > MAX_OBJECT_BYTES) {
      throw new PayloadTooLargeException({ code: 'too_large', message: '单个文件最多 2 GiB' });
    }
    const chunkSize = input.chunkSize ?? 4 * 1024 * 1024;
    if (chunkSize < MIN_CHUNK || chunkSize > MAX_CHUNK) {
      throw new BadRequestException({ code: 'bad_chunk_size', message: 'chunkSize 必须在 256KiB–16MiB 之间' });
    }

    const existing = await this.prisma.fileObject.findUnique({
      where: { classCode_space_path: { classCode: input.classCode, space: input.space, path: rel } },
    });
    if (existing && !existing.deletedAt && existing.isDir) {
      throw new ConflictException({ code: 'is_directory', message: '该路径是一个目录' });
    }
    if (existing && !existing.deletedAt) {
      const lock = await this.prisma.fileLock.findUnique({ where: { fileId: existing.id } });
      if (lock && lock.holderSno !== ctx.user.sno && lock.expiresAt.getTime() > Date.now()) {
        throw new ConflictException({
          code: 'locked',
          message: `文件正在被 ${lock.holderSno} 编辑`,
          details: { lockedBy: lock.holderSno, expiresAt: lock.expiresAt.toISOString() },
        });
      }
    }

    const uploadId = randomBytes(18).toString('base64url').replace(/[^A-Za-z0-9_-]/g, '');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(uploadId)) {
      throw new BadRequestException({ code: 'bad_upload_id', message: '生成 uploadId 失败' });
    }
    await fsp.mkdir(this.uploadDir(uploadId), { recursive: true });
    const total = this.chunkCount(input.size, chunkSize);

    try {
      await this.prisma.uploadSession.create({
        data: {
          uploadId,
          classCode: input.classCode,
          space: input.space,
          path: rel,
          totalSize: BigInt(input.size),
          chunkSize,
          chunks: [] as Prisma.InputJsonValue,
          createdBy: ctx.user.sno,
          expiresAt: new Date(Date.now() + SESSION_TTL_MS),
        },
      });
    } catch (e) {
      // 会话没有落库时，已创建的分片目录不会再有请求能清理
      await fsp.rm(this.uploadDir(uploadId), { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
    this.sweepExpired();

    return {
      uploadId,
      chunkSize,
      total,
      received: [],
      classCode: input.classCode,
      space: input.space,
      path: rel,
    };
  }

  async putChunk(
    ctx: AuthContext,
    uploadId: string,
    index: number,
    body: Buffer,
  ): Promise<{ received: number; index: number; receivedCount: number; receivedBytes: number }> {
    this.storage.assertAvailable();
    const session = await this.loadSession(ctx, uploadId);
    const totalSize = Number(session.totalSize);
    const total = this.chunkCount(totalSize, session.chunkSize);
    if (!Number.isInteger(index) || index < 0 || index >= total) {
      throw new BadRequestException({
        code: 'index_out_of_range',
        message: `分片序号越界（0–${total - 1}）`,
      });
    }
    if (!body || body.length === 0) {
      throw new BadRequestException({ code: 'empty_chunk', message: '分片内容为空' });
    }
    const expected = index === total - 1 ? totalSize - session.chunkSize * (total - 1) : session.chunkSize;
    if (body.length > expected) {
      throw new PayloadTooLargeException({
        code: 'chunk_too_large',
        message: `第 ${index} 片最多 ${expected} 字节`,
      });
    }

    const dir = this.uploadDir(uploadId);
    await fsp.mkdir(dir, { recursive: true });
    const target = path.join(dir, String(index));
    // 同一下标可能被并发重传；固定 `.tmp` 名会互相截断，rename 时一方还会 ENOENT
    const tmp = `${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await fsp.writeFile(tmp, body);
      await fsp.rename(tmp, target); // 原子就位：要么旧片要么新片
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
    }

    const received = await this.receivedIndices(uploadId);
    const receivedBytes = received.reduce((sum, i) => {
      const remain = totalSize - session.chunkSize * i;
      return sum + Math.max(0, Math.min(session.chunkSize, remain));
    }, 0);
    // chunks 仅作可观测信息，权威来源是磁盘（重启后可续传）
    await this.prisma.uploadSession
      .update({ where: { uploadId }, data: { chunks: received as unknown as Prisma.InputJsonValue } })
      .catch(() => undefined);

    return { received: body.length, index, receivedCount: received.length, receivedBytes };
  }

  async uploadStatus(ctx: AuthContext, uploadId: string) {
    this.storage.assertAvailable();
    const session = await this.loadSession(ctx, uploadId);
    const received = await this.receivedIndices(uploadId);
    return {
      uploadId,
      chunkSize: session.chunkSize,
      total: this.chunkCount(Number(session.totalSize), session.chunkSize),
      received,
      size: Number(session.totalSize),
      path: session.path,
      space: session.space as FileSpace,
      classCode: session.classCode,
      expiresAt: session.expiresAt.toISOString(),
    };
  }

  async completeUpload(
    ctx: AuthContext,
    uploadId: string,
    input: { sha256?: string; mime?: string | null },
  ): Promise<CompleteResult> {
    assertUploadId(uploadId);
    const inflight = this.completing.get(uploadId);
    if (inflight) {
      if (inflight.owner !== ctx.user.sno) {
        throw new ForbiddenException({ code: 'upload_owner', message: '不能操作他人的上传任务' });
      }
      return inflight.promise;
    }
    const promise = this.completeUploadInner(ctx, uploadId, input);
    this.completing.set(uploadId, { owner: ctx.user.sno, promise });
    try {
      return await promise;
    } finally {
      if (this.completing.get(uploadId)?.promise === promise) this.completing.delete(uploadId);
    }
  }

  private async completeUploadInner(
    ctx: AuthContext,
    uploadId: string,
    input: { sha256?: string; mime?: string | null },
  ): Promise<CompleteResult> {
    this.storage.assertAvailable();
    const session = await this.loadSession(ctx, uploadId);
    const rel = session.path;
    const space = session.space as FileSpace;
    const classCode = session.classCode;
    const totalSize = Number(session.totalSize);
    const chunkSize = session.chunkSize;
    const total = this.chunkCount(totalSize, chunkSize);

    const access = await resolveAccessWithAcl(this.prisma, ctx, classCode, space, rel);
    requireWrite(access, space);

    const received = await this.receivedIndices(uploadId);
    const receivedSet = new Set(received);
    const missing: number[] = [];
    for (let i = 0; i < total; i++) if (!receivedSet.has(i)) missing.push(i);
    if (missing.length) {
      throw new BadRequestException({
        code: 'missing_chunks',
        message: `缺少 ${missing.length} 个分片`,
        details: { missing: missing.slice(0, 20), missingCount: missing.length },
      });
    }

    const dir = this.uploadDir(uploadId);
    const mergedPath = path.join(dir, 'merged.part');
    const hash = createHash('sha256');
    let mergedSize = 0;

    // 1) 按序合并 + 计算 sha256（分片级大小再校验一次，防越界/篡改）
    const out = await fsp.open(mergedPath, 'w');
    try {
      for (let i = 0; i < total; i++) {
        const part = await fsp.readFile(this.chunkPath(uploadId, i));
        const expected = i === total - 1 ? totalSize - chunkSize * (total - 1) : chunkSize;
        if (part.length > expected) {
          throw new BadRequestException({ code: 'chunk_too_large', message: `第 ${i} 片超出预期长度` });
        }
        mergedSize += part.length;
        if (mergedSize > totalSize) {
          throw new BadRequestException({ code: 'size_mismatch', message: '分片总量超过声明的 size' });
        }
        hash.update(part);
        await out.write(part);
      }
    } finally {
      await out.close();
    }

    if (mergedSize !== totalSize) {
      throw new BadRequestException({
        code: 'size_mismatch',
        message: `合并后大小 ${mergedSize} 与声明的 ${totalSize} 不一致`,
      });
    }
    const digest = hash.digest('hex');
    const expectedHash = (input.sha256 ?? '').toLowerCase();
    if (expectedHash && expectedHash !== digest) {
      await this.dropSession(uploadId);
      throw new BadRequestException({
        code: 'hash_mismatch',
        message: 'sha256 校验失败，请重新上传',
        details: { expected: expectedHash, actual: digest },
      });
    }

    /**
     * 锁住该路径的整条祖先链（与归档/目录删除共用同一套顺序）：
     * 目录软删持有目录自身的锁，本上传持有祖先中的目录锁，两者互斥，
     * 不会出现「删除已提交、随后 upsert 把 deletedAt 清空复活」。
     */
    return withFilePathLocks(classCode, space, [rel], async () => {
      const name = basenameOf(rel);
      const mime = input.mime || guessMime(name);
      const existing = await this.prisma.fileObject.findUnique({
        where: { classCode_space_path: { classCode, space, path: rel } },
      });
      if (existing && !existing.deletedAt && existing.isDir) {
        await this.dropSession(uploadId);
        throw new ConflictException({ code: 'is_directory', message: '该路径是一个目录' });
      }
      // init 时校验过锁，但上传会话可以存活 24h；真正覆盖前必须再核一次
      if (existing && !existing.deletedAt) {
        const lock = await this.prisma.fileLock.findUnique({ where: { fileId: existing.id } });
        if (lock && lock.holderSno !== ctx.user.sno && lock.expiresAt.getTime() > Date.now()) {
          throw new ConflictException({
            code: 'locked',
            message: `文件正在被 ${lock.holderSno} 编辑`,
            details: { lockedBy: lock.holderSno, expiresAt: lock.expiresAt.toISOString() },
          });
        }
      }

      // 2) 覆盖前把旧对象留成历史版本（best-effort，对象键仍由服务端生成）
      const liveKey = this.storage.objectKey(classCode, space, rel);
      const historyKey =
        existing && existing.currentVer > 0
          ? this.storage.versionKey(classCode, space, rel, existing.currentVer)
          : null;
      const historyCopied = historyKey ? await this.storage.copyQuiet(liveKey, historyKey) : false;
      // 旧内容只剩云盘副本时本地复制必然失败：把旧 wopanPath 记进历史版本，保住可恢复引用
      const previousWopanPath = existing?.storageKind === 'wopan' ? existing.wopanPath : null;

      // 3) 上传新对象（流式，避免 2 GiB 全量进内存）
      const stream = createReadStream(mergedPath);
      await this.storage.putStream(liveKey, stream, mergedSize, mime);

      // 4) 落库：FileObject + FileVersion（version 递增、currentVer 同步）
      let saved: CompleteResult;
      try {
        saved = await this.prisma.$transaction(async (tx) => {
          await this.ensureDirChain(tx, classCode, space, parentOf(rel), ctx.user.sno);
          const row = await tx.fileObject.upsert({
            where: { classCode_space_path: { classCode, space, path: rel } },
            create: {
              classCode,
              space,
              path: rel,
              name,
              isDir: false,
              size: BigInt(mergedSize),
              mime,
              sha256: digest,
              ownerSno: ctx.user.sno,
              currentVer: 1,
            },
            update: {
              name,
              isDir: false,
              size: BigInt(mergedSize),
              mime,
              sha256: digest,
              ownerSno: ctx.user.sno,
              // 原子自增：两个并发 complete 不会算出相同的版本号
              currentVer: { increment: 1 },
              deletedAt: null,
              // 覆盖后本地已有新对象；之前可能只剩云盘的副本不能再当权威
              storageKind: 'local',
              wopanPath: null,
            },
          });
          // 旧内容已复制到不可变版本键，旧版本行不能再指向即将被覆盖的 live 键
          if (existing && existing.currentVer > 0) {
            await tx.fileVersion.updateMany({
              where: { fileId: existing.id, version: existing.currentVer },
              data: {
                // 复制成功才把旧版本指向不可变键；失败时保留旧元数据，并由 wopanPath 兜底
                ...(historyCopied && historyKey ? { objectKey: historyKey } : {}),
                wopanPath: previousWopanPath,
              },
            });
          }
          await tx.fileVersion.create({
            data: {
              fileId: row.id,
              version: row.currentVer,
              size: BigInt(mergedSize),
              sha256: digest,
              objectKey: liveKey,
              createdBy: ctx.user.sno,
            },
          });
          return {
            id: String(row.id),
            path: row.path,
            size: Number(row.size),
            sha256: digest,
            version: row.currentVer,
          };
        });
      } catch (e) {
        /**
         * 事务已回滚：数据库当前版本/元数据仍是旧的，可 live 键（路径当前内容的固定键）
         * 已被新内容覆盖。两种情况分别补偿：
         *   · 覆盖前已成功复制历史对象（historyCopied）→ 把旧内容复制回 live，
         *     让「内容 ↔ sha/size/版本历史」重新一致；
         *   · 原本没有行（新文件）→ 只有确认现在仍没有行时才清理孤儿对象
         *     （并发请求可能已建好行并指向它；数据库不可达时宁可留下孤儿）。
         * 无法恢复时记录错误，不吞掉原始异常。
         */
        try {
          if (historyCopied && historyKey) {
            const restored = await this.storage.copyQuiet(historyKey, liveKey);
            if (!restored) {
              this.logger.error(
                `上传落库失败后无法恢复 live 对象：${classCode}/${space}/${rel}（旧版本仍在 ${historyKey}）`,
              );
            }
          } else if (!existing) {
            const row = await this.prisma.fileObject.findUnique({
              where: { classCode_space_path: { classCode, space, path: rel } },
              select: { id: true },
            });
            if (!row) await this.storage.removeQuiet(liveKey);
          }
        } catch {
          /* 补偿本身失败不覆盖原始错误 */
        }
        throw e;
      }

      /**
       * 云盘策略（2026-12-05）：
       *
       *   A. 文档类（doc/xls/ppt/txt/pdf…）→ **双备**：本地留 + 云盘也放一份
       *      文档是真正不可再生的东西，机器挂了不能只剩云盘一份孤本摸不到。
       *      下载仍走本地（快），云盘作为灾备副本。
       *
       *   B. 其它且 > 阈值（默认 25MB）→ **只留云盘**：上云成功后删本地，
       *      下载走 302 直链。这类通常是图片/视频/压缩包，体积大、可再生成。
       *
       * 上云失败两种情况都不动本地 —— 功能降级但数据不丢。
       */
      const offloadAt = Number(process.env.WOPAN_OFFLOAD_BYTES ?? 25 * 1024 * 1024);
      const docLike = isDocumentLike(name);
      if (this.wopan.enabled && (docLike || mergedSize > offloadAt)) {
        const remote = this.wopan.remotePath(classCode, space, rel);
        const uploaded = await this.wopan.upload(mergedPath, remote);
        if (uploaded) {
          if (docLike) {
            await this.prisma.fileObject.update({
              where: { id: BigInt(saved.id) },
              data: { storageKind: 'both', wopanPath: uploaded },
            });
            this.logger.log(`文档已双备（本地 + 云盘）${(mergedSize / 1048576).toFixed(1)}MB → ${uploaded}`);
          } else {
            // 先让数据库指向云盘，再删本地：反过来一旦落库失败，本地已被删、DB 还写 local
            await this.prisma.fileObject.update({
              where: { id: BigInt(saved.id) },
              data: { storageKind: 'wopan', wopanPath: uploaded },
            });
            await this.storage.removeQuiet(liveKey);
            this.logger.log(`已转存云盘 ${(mergedSize / 1048576).toFixed(1)}MB → ${uploaded}`);
          }
        }
      }

      await this.dropSession(uploadId);
      return saved;
    }, { db: this.prisma });
  }

  async abortUpload(ctx: AuthContext, uploadId: string): Promise<{ ok: true }> {
    this.storage.assertAvailable();
    await this.loadSession(ctx, uploadId);
    await this.dropSession(uploadId);
    return { ok: true };
  }

  // =====================================================================
  // 下载（302 预签名）
  // =====================================================================

  async buildDownloadUrl(
    ctx: AuthContext,
    q: { classCode: string; space: FileSpace; path: string; inline?: '0' | '1' },
  ): Promise<{ url: string; expiresIn: number; name: string; mime: string }> {
    this.storage.assertAvailable();
    const rel = normalizeRelPath(q.path);
    const access = await resolveAccessWithAcl(this.prisma, ctx, q.classCode, q.space, rel);
    if (!access.canRead) throw new ForbiddenException({ code: 'forbidden', message: '无权访问' });
    // 班务区：同学只能看到文件名，内容（含签名直链）要班委及以上
    requireReadContent(access, q.space);
    if (!rel) throw new BadRequestException({ code: 'bad_path', message: '缺少文件路径' });

    const row = await this.prisma.fileObject.findUnique({
      where: { classCode_space_path: { classCode: q.classCode, space: q.space, path: rel } },
    });
    if (!row || row.deletedAt) {
      throw new NotFoundException({ code: 'file_not_found', message: '文件不存在' });
    }
    if (row.isDir) {
      throw new BadRequestException({ code: 'is_directory', message: '该路径是一个目录' });
    }

    /**
     * MIME 与呈现方式。
     *
     * ## `inline` 不再是"客户端说了算"（2026-12-09 安全审查 C1）
     *
     * 原来是 `q.inline === '1' ? true : ...` —— 只要带 `inline=1`
     * 就**无条件内联**，`isInlineSafe` 那套黑名单（html/svg/xml/js/json）
     * 等于没有。配合"上传方自述 MIME"，攻击者能：
     *
     *   上传 evil.html → 调 `/files/download?inline=1`（登录态接口，
     *   会为它重新签一个合法的 `inline=1 + text/html`）→ 同源渲染 → 偷 token
     *
     * 所以现在：**危险类型永远强制 attachment**，`inline=1` 只对
     * 白名单内的类型生效。这是服务端策略，不接受客户端覆盖。
     *
     * MIME 也一并收口：客户端自述的 `mime` 若声明成可执行类型
     * （text/html、application/xhtml+xml、image/svg+xml），
     * 一律降级成 `application/octet-stream` —— 防止"扩展名安全但 MIME 有毒"。
     */
    const safeInline = isInlineSafe(row.name);
    const inline = safeInline ? q.inline !== '0' : false;

    const declared = (row.mime || guessMime(row.name) || '').toLowerCase().trim();
    const DANGEROUS_MIME = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|application\/javascript|text\/javascript)/;
    const mime = DANGEROUS_MIME.test(declared) ? 'application/octet-stream' : declared || 'application/octet-stream';

    /**
     * 云盘文件：换成联通 CDN 直链，浏览器直接去 CDN 取，不经过我们这台机器。
     * 拿不到直链（云盘刚重启/口令过期）就回落到本地对象 —— 但这类文件本地已经删了，
     * 所以再退一步返回 409，让前端提示「稍后重试」而不是给个 404 让人以为文件没了。
     */
    if (row.storageKind === 'wopan' && row.wopanPath) {
      const link = await this.wopan.directLink(row.wopanPath);
      if (link) return { url: link, expiresIn: 0, name: row.name, mime };
      throw new ConflictException({
        code: 'wopan_unavailable',
        message: '文件在联通云盘上，暂时取不到直链，请稍后重试',
      });
    }

    const url = await this.storage.presignedGet(
      this.storage.objectKey(row.classCode, row.space as FileSpace, row.path),
      { filename: row.name, mime, inline },
    );
    return { url, expiresIn: this.storage.keyTtl, name: row.name, mime };
  }

  // =====================================================================
  // 软删 / mkdir
  // =====================================================================

  async softDelete(ctx: AuthContext, q: FileTarget): Promise<{ ok: true; deleted: number }> {
    this.storage.assertAvailable();
    const rel = normalizeRelPath(q.path);
    const access = await resolveAccessWithAcl(this.prisma, ctx, q.classCode, q.space, rel);
    requireWrite(access, q.space);
    if (!rel) throw new BadRequestException({ code: 'bad_path', message: '不能删除 space 根目录' });

    /**
     * 接入共享路径锁：目标路径（及其祖先）与上传 complete / 归档写入 / mkdir 的
     * 祖先路径锁相交。目录删除持有目录自身的锁，任何写入其下文件的请求都会在
     * 族谱上的同一节点排队，避免「删除已提交 → 写入方 upsert 又清空 deletedAt」
     * 把已删除文件/目录复活，或出现版本与对象键错位。
     *
     * 判断与更新全部放在锁内重新读取（等锁期间目标可能已被改成用户文件、被删、
     * 或子树里多了别人的文件）。
     */
    return withFilePathLocks(q.classCode, q.space, [rel], async () => {
      const fresh = await resolveAccessWithAcl(this.prisma, ctx, q.classCode, q.space, rel);
      requireWrite(fresh, q.space);

      const row = await this.prisma.fileObject.findUnique({
        where: { classCode_space_path: { classCode: q.classCode, space: q.space, path: rel } },
      });
      if (!row || row.deletedAt) {
        throw new NotFoundException({ code: 'file_not_found', message: '文件不存在' });
      }

      /**
       * 公共空间所有人都能写，但**删别人的东西**不行（2026-12-06）。
       * 班务区本来就是班委的地盘，不受这条限制。
       */
      const now = new Date();
      const scope: Prisma.FileObjectWhereInput = {
        classCode: q.classCode,
        space: q.space,
        deletedAt: null,
        OR: [{ path: rel }, { path: { startsWith: `${rel}/` } }],
      };
      /**
       * 公共空间「只能删自己的」必须**连子树一起判**。
       *
       * 只查顶层那一行是不够的：同学 A 建了空目录 `共享`，同学 B 往里传了文件，
       * A 删 `共享` 时顶层 owner 确实是 A，但 updateMany 会把整棵子树一起软删 ——
       * B 的文件跟着消失，A 甚至不知道自己删了别人的东西。
       */
      if (q.space === 'public' && !fresh.canManageOthers) {
        const foreign = await this.prisma.fileObject.count({
          where: { ...scope, ownerSno: { not: ctx.user.sno } },
        });
        if (foreign > 0) {
          throw new ForbiddenException({
            code: 'not_owner',
            message: `公共空间里只能删除自己的文件（这个文件夹里还有 ${foreign} 个别人上传的文件）`,
          });
        }
      }

      const targets = await this.prisma.fileObject.findMany({ where: scope, select: { id: true } });
      const ids = targets.map((t) => t.id);

      const [, updated] = await this.prisma.$transaction([
        this.prisma.fileLock.deleteMany({ where: { fileId: { in: ids } } }),
        this.prisma.fileObject.updateMany({ where: { id: { in: ids } }, data: { deletedAt: now } }),
      ]);

      // 对象本身保留（软删），硬删由后续回收站任务处理
      return { ok: true, deleted: updated.count };
    }, { db: this.prisma });
  }

  async mkdir(ctx: AuthContext, q: FileTarget): Promise<{ id: string; path: string; isDir: true }> {
    this.storage.assertAvailable();
    const rel = normalizeRelPath(q.path);
    const access = await resolveAccessWithAcl(this.prisma, ctx, q.classCode, q.space, rel);
    requireWrite(access, q.space);
    if (!rel) throw new BadRequestException({ code: 'bad_path', message: '缺少目录路径' });

    // 与上传/归档/删除共用祖先路径锁：目录删除与在建目录不会互相复活
    return withFilePathLocks(q.classCode, q.space, [rel], async () => {
      const clash = await this.prisma.fileObject.findUnique({
        where: { classCode_space_path: { classCode: q.classCode, space: q.space, path: rel } },
      });
      // 软删的普通文件仍占用唯一路径；直接 upsert 会把它的行改成目录，
      // 连同 currentVer / 版本记录一起继承过去，必须明确拒绝。
      if (clash && !clash.isDir) {
        throw new ConflictException({ code: 'not_a_directory', message: '同名文件已存在' });
      }

      const row = await this.prisma.$transaction(async (tx) => {
        await this.ensureDirChain(tx, q.classCode, q.space, parentOf(rel), ctx.user.sno);
        const saved = await tx.fileObject.upsert({
          where: { classCode_space_path: { classCode: q.classCode, space: q.space, path: rel } },
          create: {
            classCode: q.classCode,
            space: q.space,
            path: rel,
            name: basenameOf(rel),
            isDir: true,
            size: BigInt(0),
            ownerSno: ctx.user.sno,
          },
          update: { deletedAt: null },
        });
        // 预检后仍可能被并发上传占成普通文件；事务内复核，避免把文件变成目录
        if (!saved.isDir) {
          throw new ConflictException({ code: 'not_a_directory', message: '同名文件已存在' });
        }
        return saved;
      });
      return { id: String(row.id), path: row.path, isDir: true };
    }, { db: this.prisma });
  }

  /** 逐级建目录行（幂等） */
  private async ensureDirChain(
    tx: Prisma.TransactionClient,
    classCode: string,
    space: string,
    dirPath: string,
    ownerSno: string,
  ): Promise<void> {
    if (!dirPath) return;
    const segments = dirPath.split('/');
    for (let i = 1; i <= segments.length; i++) {
      const current = segments.slice(0, i).join('/');
      const found = await tx.fileObject.findUnique({
        where: { classCode_space_path: { classCode, space, path: current } },
      });
      if (found) {
        // 不能把同名普通文件当目录用（父路径是文件时直接拒绝，别再向下建子项）
        if (!found.isDir) {
          throw new ConflictException({ code: 'not_a_directory', message: `路径 ${current} 已被同名文件占用` });
        }
        if (found.deletedAt) {
          await tx.fileObject.update({ where: { id: found.id }, data: { deletedAt: null } });
        }
        continue;
      }
      await tx.fileObject.create({
        data: {
          classCode,
          space,
          path: current,
          name: segments[i - 1],
          isDir: true,
          size: BigInt(0),
          ownerSno,
        },
      });
    }
  }

  // =====================================================================
  // 编辑锁：lock / heartbeat / unlock
  // =====================================================================

  private async targetFileFor(ctx: AuthContext, q: FileTarget, needWrite: boolean) {
    const rel = normalizeRelPath(q.path);
    const access = await resolveAccessWithAcl(this.prisma, ctx, q.classCode, q.space, rel);
    if (needWrite) requireWrite(access, q.space);
    const row = await this.prisma.fileObject.findUnique({
      where: { classCode_space_path: { classCode: q.classCode, space: q.space, path: rel } },
    });
    if (!row || row.deletedAt) {
      throw new NotFoundException({ code: 'file_not_found', message: '文件不存在' });
    }
    if (row.isDir) {
      throw new BadRequestException({ code: 'is_directory', message: '目录不能加编辑锁' });
    }
    return row;
  }

  async lock(
    ctx: AuthContext,
    q: FileTarget & { ttlMin?: number },
  ): Promise<{ fileId: string; lockedBy: string; expiresAt: string; ttlMin: number }> {
    this.storage.assertAvailable();
    const rel = normalizeRelPath(q.path);
    return withFilePathLocks(q.classCode, q.space, [rel], async () => {
      const file = await this.targetFileFor(ctx, q, true);
      const ttlMin = q.ttlMin ?? Math.round(LOCK_TTL_MS / 60000);
      const expiresAt = new Date(Date.now() + ttlMin * 60 * 1000);

      const current = await this.prisma.fileLock.findUnique({ where: { fileId: file.id } });
      if (current && current.holderSno !== ctx.user.sno && current.expiresAt.getTime() > Date.now()) {
        throw new ConflictException({
          code: 'locked',
          message: `文件正在被 ${current.holderSno} 编辑`,
          details: { lockedBy: current.holderSno, expiresAt: current.expiresAt.toISOString() },
        });
      }

      const saved = await this.prisma.fileLock.upsert({
        where: { fileId: file.id },
        create: { fileId: file.id, holderSno: ctx.user.sno, expiresAt },
        update: { holderSno: ctx.user.sno, expiresAt, createdAt: new Date() },
      });
      return {
        fileId: String(saved.fileId),
        lockedBy: saved.holderSno,
        expiresAt: saved.expiresAt.toISOString(),
        ttlMin,
      };
    }, { db: this.prisma });
  }

  async heartbeat(
    ctx: AuthContext,
    q: FileTarget,
  ): Promise<{ fileId: string; lockedBy: string; expiresAt: string }> {
    this.storage.assertAvailable();
    const rel = normalizeRelPath(q.path);
    return withFilePathLocks(q.classCode, q.space, [rel], async () => {
      const file = await this.targetFileFor(ctx, q, false);
      const current = await this.prisma.fileLock.findUnique({ where: { fileId: file.id } });
      if (!current) {
        throw new ConflictException({ code: 'lock_lost', message: '编辑锁已失效，请重新加锁' });
      }
      if (current.holderSno !== ctx.user.sno) {
        throw new ForbiddenException({ code: 'lock_owner', message: '锁由他人持有' });
      }
      const saved = await this.prisma.fileLock.update({
        where: { fileId: file.id },
        data: { expiresAt: new Date(Date.now() + LOCK_TTL_MS) },
      });
      return {
        fileId: String(saved.fileId),
        lockedBy: saved.holderSno,
        expiresAt: saved.expiresAt.toISOString(),
      };
    }, { db: this.prisma });
  }

  async unlock(ctx: AuthContext, q: FileTarget & { force?: boolean }): Promise<{ ok: true }> {
    this.storage.assertAvailable();
    const rel = normalizeRelPath(q.path);
    return withFilePathLocks(q.classCode, q.space, [rel], async () => {
      const file = await this.targetFileFor(ctx, q, false);
      const current = await this.prisma.fileLock.findUnique({ where: { fileId: file.id } });
      if (!current) return { ok: true } as const;

      if (current.holderSno !== ctx.user.sno) {
        const rank = accessRank(ctx, q.classCode);
        if (!q.force || rank < roleRank('class_admin')) {
          throw new ForbiddenException({
            code: 'lock_owner',
            message: '锁由他人持有，只有班长可强制解锁',
            details: { lockedBy: current.holderSno },
          });
        }
        this.logger.warn(`${ctx.user.sno} 强制解锁 ${q.classCode}/${q.space}/${q.path}（原持有者 ${current.holderSno}）`);
      }
      await this.prisma.fileLock.delete({ where: { fileId: file.id } });
      return { ok: true } as const;
    }, { db: this.prisma });
  }

  // =====================================================================
  // 版本（只读，供后续前端/审计使用）
  // =====================================================================

  async versions(ctx: AuthContext, q: FileTarget) {
    this.storage.assertAvailable();
    const rel = normalizeRelPath(q.path);
    // 版本历史会带出每次的内容快照，同样按内容权限管
    requireReadContent(await resolveAccessWithAcl(this.prisma, ctx, q.classCode, q.space, rel), q.space);
    const row = await this.prisma.fileObject.findUnique({
      where: { classCode_space_path: { classCode: q.classCode, space: q.space, path: rel } },
    });
    if (!row || row.deletedAt) throw new NotFoundException({ code: 'file_not_found', message: '文件不存在' });
    const list = await this.prisma.fileVersion.findMany({
      where: { fileId: row.id },
      orderBy: { version: 'desc' },
    });
    return {
      id: String(row.id),
      currentVer: row.currentVer,
      items: list.map((v) => ({
        version: v.version,
        size: Number(v.size),
        sha256: v.sha256,
        createdBy: v.createdBy,
        createdAt: v.createdAt.toISOString(),
      })),
    };
  }
}
