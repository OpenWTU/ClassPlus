import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { Client } from 'minio';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fsp } from 'node:fs';
import { dirname, join, resolve as resolvePath, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import type { FileSpace } from '@classplus/shared';

/** local 模式：签名 URL 默认有效期（秒） */
const LOCAL_TTL_DEFAULT = 900;

/** 预签名有效期（秒），可用 MINIO_URL_EXPIRY 覆盖；S3 上限 7 天 */
const DEFAULT_EXPIRY = 900;
const MAX_EXPIRY = 7 * 24 * 3600;

const REQUIRED_ENV = [
  'MINIO_ENDPOINT',
  'MINIO_PORT',
  'MINIO_USE_SSL',
  'MINIO_ACCESS_KEY',
  'MINIO_SECRET_KEY',
  'MINIO_BUCKET',
] as const;

export type ObjectKey = string;

/**
 * MinIO 适配层。
 *
 * 设计要点：
 * 1) 构造函数绝不抛异常——环境变量缺失/非法时只把 ready 置 false，
 *    之后所有调用走 assertReady() 抛 503 storage_unavailable（契约第 6 节）。
 * 2) 对象键只在这里生成，客户端永远拿不到也传不进对象键。
 * 3) bucket 惰性创建，失败只记日志不阻塞请求路径。
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger('MinioStorage');
  private client: Client | null = null;
  private bucket = '';
  private bucketEnsured = false;
  private readonly expiry: number;

  /** 存储后端：minio | local | off(未配置则整体 503) */
  readonly mode: 'minio' | 'local' | 'off';
  private localRoot = '';
  private signKey = '';

  readonly missingEnv: string[] = [];

  constructor() {
    const missing = REQUIRED_ENV.filter((k) => !(process.env[k] ?? '').trim());
    this.missingEnv = [...missing];

    const rawExpiry = Number(process.env.MINIO_URL_EXPIRY ?? DEFAULT_EXPIRY);
    this.expiry = Number.isFinite(rawExpiry) && rawExpiry > 0 ? Math.min(Math.floor(rawExpiry), MAX_EXPIRY) : DEFAULT_EXPIRY;

    if (missing.length) {
      const dir = (process.env.STORAGE_DIR ?? '').trim();
      if (dir) {
        // 本地文件系统后端：与 MinIO 等价的最小接口，供 1 核小机器或 MinIO 未就绪时使用。
        // 不静默降级到「假装成功」——它是真实存储，只是把对象落在磁盘上。
        this.localRoot = resolvePath(dir);
        this.signKey = (process.env.STORAGE_SECRET ?? process.env.JWT_SECRET ?? '').trim();
        if (!this.signKey) {
          this.logger.warn('STORAGE_DIR 已设置但缺少 STORAGE_SECRET/JWT_SECRET，签名 URL 无法生成，降级为 503');
          this.mode = 'off';
          this.missingEnv.push('STORAGE_SECRET');
          return;
        }
        this.mode = 'local';
        this.logger.log(`对象存储：本地文件系统模式 root=${this.localRoot}`);
        return;
      }
      this.mode = 'off';
      this.logger.warn(`对象存储未配置，file 域全部接口降级为 503（缺 ${missing.join(', ')}，可设 STORAGE_DIR 启用本地模式）`);
      return;
    }
    this.mode = 'minio';

    const portRaw = (process.env.MINIO_PORT ?? '').trim();
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      this.logger.warn(`MINIO_PORT 非法（${portRaw}），file 域全部接口降级为 503`);
      this.missingEnv.push('MINIO_PORT');
      return;
    }
    const sslRaw = (process.env.MINIO_USE_SSL ?? '').trim().toLowerCase();
    if (!['1', '0', 'true', 'false', 'yes', 'no', 'on', 'off'].includes(sslRaw)) {
      this.logger.warn(`MINIO_USE_SSL 非法（${sslRaw}），file 域全部接口降级为 503`);
      this.missingEnv.push('MINIO_USE_SSL');
      return;
    }
    const useSSL = ['1', 'true', 'yes', 'on'].includes(sslRaw);

    try {
      this.client = new Client({
        endPoint: (process.env.MINIO_ENDPOINT ?? '').trim(),
        port,
        useSSL,
        accessKey: (process.env.MINIO_ACCESS_KEY ?? '').trim(),
        secretKey: (process.env.MINIO_SECRET_KEY ?? '').trim(),
        region: (process.env.MINIO_REGION ?? 'us-east-1').trim() || 'us-east-1',
      });
      this.bucket = (process.env.MINIO_BUCKET ?? '').trim();
      this.logger.log(`对象存储已就绪：${process.env.MINIO_ENDPOINT}:${port} bucket=${this.bucket} ssl=${useSSL}`);
    } catch (e) {
      this.logger.warn(`MinIO 客户端初始化失败，file 域降级为 503：${(e as Error).message}`);
      this.client = null;
      this.bucket = '';
    }
  }

  get ready(): boolean {
    if (this.mode === 'local') return true;
    return this.client !== null && this.bucket.length > 0;
  }

  get keyTtl(): number {
    return this.expiry;
  }

  /** 就绪闸门（业务层用这个）。未就绪 → 503 storage_unavailable */
  assertAvailable(): void {
    if (!this.ready) {
      throw new ServiceUnavailableException({
        code: 'storage_unavailable',
        message: '对象存储未配置',
        details: this.missingEnv.length ? { missing: this.missingEnv } : undefined,
      });
    }
  }

  /** minio 内部用：未就绪 → 503；就绪返回 client */
  assertReady(): Client {
    if (this.mode === 'local') {
      // local 模式没有 MinIO Client；调用方必须先看 mode，这里只是防御
      throw new ServiceUnavailableException({ code: 'storage_mode_mismatch', message: '本地存储模式无 MinIO 客户端' });
    }
    if (!this.ready || !this.client) {
      throw new ServiceUnavailableException({
        code: 'storage_unavailable',
        message: '对象存储未配置',
        details: this.missingEnv.length ? { missing: this.missingEnv } : undefined,
      });
    }
    return this.client;
  }

  // ---------------------------------------------------------------------
  // 对象键：唯一生成点（drive.md §8.3 第 1 条）
  // ---------------------------------------------------------------------

  /** 当前版本对象键：ws/<classCode>/<space>/<path> */
  objectKey(classCode: string, space: FileSpace, relPath: string): ObjectKey {
    return `ws/${classCode}/${space}/${relPath}`;
  }

  /**
   * 历史版本对象键：versions/<classCode>/<space>/<sha256(path) 前 32 位>@v<n>。
   * 用路径摘要而不是完整路径，避免长路径把 objectKey 顶到 VarChar(512) 之外；
   * 版本对象不进权限命名空间，只有服务端按 FileVersion.objectKey 回读。
   */
  versionKey(classCode: string, space: FileSpace, relPath: string, version: number): ObjectKey {
    const digest = createHash('sha256').update(relPath).digest('hex').slice(0, 32);
    return `versions/${classCode}/${space}/${digest}@v${version}`;
  }

  // ---------------------------------------------------------------------
  // 基本读写
  // ---------------------------------------------------------------------

  private async ensureBucket(client: Client): Promise<void> {
    if (this.bucketEnsured) return;
    try {
      const exists = await client.bucketExists(this.bucket);
      if (!exists) await client.makeBucket(this.bucket, process.env.MINIO_REGION ?? '');
      this.bucketEnsured = true;
    } catch (e) {
      // 无 bucket 管理权限时也允许继续（put 会给出真实错误）
      this.logger.warn(`bucket 检查/创建失败（继续尝试写入）：${(e as Error).message}`);
      this.bucketEnsured = true;
    }
  }

  private fail(action: string, e: unknown): never {
    this.logger.error(`${action} 失败：${(e as Error).message}`);
    throw new ServiceUnavailableException({
      code: 'storage_error',
      message: '对象存储暂时不可用',
    });
  }

  // ---------------------------------------------------------------------
  // local 模式：磁盘对象 + HMAC 签名 URL
  // ---------------------------------------------------------------------

  /** 把对象键映射成磁盘路径，并拦住路径穿越 */
  private localPath(key: ObjectKey): string {
    // MinIO/未配置模式没有本地根目录；空 root 会让绝对 key 通过前缀检查
    if (this.mode !== 'local' || !this.localRoot) {
      throw new ServiceUnavailableException({ code: 'storage_mode_mismatch', message: '当前不是本地存储模式' });
    }
    const full = resolvePath(join(this.localRoot, key));
    if (full !== this.localRoot && !full.startsWith(this.localRoot + sep)) {
      throw new ServiceUnavailableException({ code: 'storage_bad_key', message: '非法的对象键' });
    }
    return full;
  }

  /**
   * 本地下载签名。
   *
   * ## 为什么必须把 `inline` / `mime` / `name` 一起签进去（2026-12-09 安全审查 C1）
   *
   * 原来只签 `key\nexp`。而 `/files/raw` 是 `@Public` 的，
   * `Content-Type`、`Content-Disposition: inline|attachment`、文件名
   * 全部直接取自 **query**。三者不在签名覆盖范围内，于是：
   *
   *   1. 同班同学上传一个 `evil.html`（`space=public` 时任何成员可写）
   *   2. 访问 `...&inline=1&m=text/html` —— 签名照常通过
   *   3. 浏览器在**同源**下渲染攻击者 HTML（`/api/` 与 SPA 同 origin）
   *   4. `localStorage` 里的 access/refresh token 被读走 → 账号接管
   *
   * 因为站内是班长/班委身份，这条链的终点是**最快的一条提权路径**。
   *
   * 现在四项一起纳入 HMAC：签名不再只证明"哪个对象"，
   * 还证明"以什么类型、怎么呈现、叫什么名字"。
   * 调用方必须使用 `verifyLocal` 的返回值，不能再用 query 里的原始值。
   */
  private localSig(
    key: ObjectKey,
    exp: number,
    inline: boolean,
    mime: string,
    name: string,
  ): string {
    return createHmac('sha256', this.signKey)
      .update(`${key}\n${exp}\n${inline ? 1 : 0}\n${mime}\n${name}`)
      .digest('base64url');
  }

  /** 生成一个带完整呈现参数的签名 */
  signLocal(key: ObjectKey, expSec: number, inline: boolean, mime: string, name: string): string {
    return this.localSig(key, Math.floor(expSec), inline, mime, name);
  }

  /**
   * 校验本地下载签名。
   *
   * 返回**签名覆盖的**呈现参数 —— 调用方必须用这里的值写响应头，
   * 不能回头去读 query（否则等于没签）。
   */
  verifyLocal(
    key: ObjectKey,
    expRaw: string,
    sig: string,
    inline: boolean,
    mime: string,
    name: string,
  ): { path: string; inline: boolean; mime: string; name: string } {
    // 本地签名端点不能在其他存储模式下回退到空密钥 HMAC
    if (this.mode !== 'local' || !this.signKey) {
      throw new ServiceUnavailableException({ code: 'storage_mode_mismatch', message: '当前不是本地存储模式' });
    }
    const exp = Number(expRaw);
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) {
      throw new ServiceUnavailableException({ code: 'link_expired', message: '下载链接已过期' });
    }
    const want = Buffer.from(this.localSig(key, Math.floor(exp), inline, mime, name));
    const got = Buffer.from(String(sig ?? ''));
    if (want.length !== got.length || !timingSafeEqual(want, got)) {
      throw new ServiceUnavailableException({ code: 'bad_signature', message: '下载链接无效' });
    }
    return { path: this.localPath(key), inline, mime, name };
  }

  readLocal(key: ObjectKey): Readable {
    return createReadStream(this.localPath(key));
  }

  /**
   * 打开对象并同时取得长度，供下载响应头与字节流使用同一个文件句柄。
   * 分开 stat/open 时，原子替换可能让 Content-Length 与实际内容属于两版对象。
   */
  async openLocal(key: ObjectKey): Promise<{ stream: Readable; size: number } | null> {
    let handle: Awaited<ReturnType<typeof fsp.open>> | null = null;
    try {
      handle = await fsp.open(this.localPath(key), 'r');
      const st = await handle.stat();
      if (!st.isFile()) {
        await handle.close();
        return null;
      }
      return { stream: handle.createReadStream({ autoClose: true }), size: st.size };
    } catch {
      if (handle) await handle.close().catch(() => undefined);
      return null;
    }
  }

  async statLocal(key: ObjectKey): Promise<{ size: number } | null> {
    try {
      const st = await fsp.stat(this.localPath(key));
      return { size: st.size };
    } catch {
      return null;
    }
  }

  async putBuffer(key: ObjectKey, body: Buffer, mime?: string | null): Promise<void> {
    if (this.mode === 'local') {
      const dest = this.localPath(key);
      const tmp = `${dest}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        await fsp.mkdir(dirname(dest), { recursive: true });
        await fsp.writeFile(tmp, body);
        // 先写临时文件再原子替换：失败时旧对象保持完整，不会留下半截内容
        await fsp.rename(tmp, dest);
        return;
      } catch (e) {
        await fsp.rm(tmp, { force: true }).catch(() => undefined);
        this.fail(`writeFile(${key})`, e);
      }
    }
    const client = this.assertReady();
    await this.ensureBucket(client);
    try {
      await client.putObject(this.bucket, key, body, body.length, {
        'Content-Type': mime || 'application/octet-stream',
      });
    } catch (e) {
      this.fail(`putObject(${key})`, e);
    }
  }

  async putStream(key: ObjectKey, body: Readable, size: number, mime?: string | null): Promise<void> {
    if (this.mode === 'local') {
      let tmp = '';
      try {
        const dest = this.localPath(key);
        tmp = `${dest}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
        await fsp.mkdir(dirname(dest), { recursive: true });
        await pipeline(body, createWriteStream(tmp));
        const st = await fsp.stat(tmp);
        if (st.size !== size) throw new Error(`落盘字节数不符：期望 ${size} 实际 ${st.size}`);
        // 直接写 dest 会在失败时截断旧对象（live key 是固定键），必须临时文件 + rename
        await fsp.rename(tmp, dest);
        return;
      } catch (e) {
        body.destroy();
        if (tmp) await fsp.rm(tmp, { force: true }).catch(() => undefined);
        this.fail(`writeStream(${key})`, e);
      }
    }
    const client = this.assertReady();
    await this.ensureBucket(client);
    try {
      await client.putObject(this.bucket, key, body, size, {
        'Content-Type': mime || 'application/octet-stream',
      });
    } catch (e) {
      body.destroy();
      this.fail(`putObject(${key})`, e);
    }
  }

  /** 服务端复制（保留历史版本用）；失败只记日志，不影响主流程 */
  async copyQuiet(srcKey: ObjectKey, dstKey: ObjectKey): Promise<boolean> {
    if (this.mode === 'local') {
      try {
        const src = this.localPath(srcKey);
        const dst = this.localPath(dstKey);
        await fsp.mkdir(dirname(dst), { recursive: true });
        await fsp.copyFile(src, dst);
        return true;
      } catch (e) {
        this.logger.warn(`本地复制 ${srcKey} → ${dstKey} 失败：${(e as Error).message}`);
        return false;
      }
    }
    if (!this.ready || !this.client) return false;
    try {
      await this.client.copyObject(this.bucket, dstKey, `${this.bucket}/${srcKey}`);
      return true;
    } catch (e) {
      this.logger.warn(`copyObject(${srcKey} → ${dstKey}) 失败：${(e as Error).message}`);
      return false;
    }
  }

  async removeQuiet(key: ObjectKey): Promise<void> {
    if (this.mode === 'local') {
      try {
        await fsp.unlink(this.localPath(key));
      } catch (e) {
        this.logger.warn(`本地删除 ${key} 失败：${(e as Error).message}`);
      }
      return;
    }
    if (!this.ready || !this.client) return;
    try {
      await this.client.removeObject(this.bucket, key);
    } catch (e) {
      this.logger.warn(`removeObject(${key}) 失败：${(e as Error).message}`);
    }
  }

  /** 生成预签名 GET URL（下载 302 用） */
  async presignedGet(
    key: ObjectKey,
    opts: { filename?: string; mime?: string | null; inline?: boolean } = {},
  ): Promise<string> {
    if (this.mode === 'local') {
      const exp = Math.floor(Date.now() / 1000) + this.expiry;
      const name = opts.filename ?? 'download';
      const mime = opts.mime ?? '';
      const inline = Boolean(opts.inline);
      // 签名覆盖呈现参数：拿到链接的人改不了 Content-Type / inline / 文件名
      const sig = this.localSig(key, exp, inline, mime, name);
      const q = new URLSearchParams({
        k: key,
        e: String(exp),
        s: sig,
        n: name,
        i: inline ? '1' : '0',
        m: mime,
      });
      return `/api/files/raw?${q.toString()}`;
    }
    const client = this.assertReady();
    const disposition = opts.inline ? 'inline' : 'attachment';
    const safeName = (opts.filename ?? 'download').replace(/["\\\r\n]/g, '_');
    const headers: Record<string, string> = {
      'response-content-disposition': `${disposition}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    };
    if (opts.mime) headers['response-content-type'] = opts.mime;
    try {
      return await client.presignedGetObject(this.bucket, key, this.expiry, headers);
    } catch (e) {
      this.fail(`presignedGetObject(${key})`, e);
    }
  }
}
