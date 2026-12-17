import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  PayloadTooLargeException,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { pipeline } from 'node:stream/promises';
import { Ctx, RequireRole } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import type { AuthContext, FileSpace } from '@classplus/shared';
import { FileService, MAX_CHUNK_BYTES } from './file.service';
import { clearAcl, listAcls, setAcl } from './file.acl';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from './storage.service';
import { Public } from '../../common/auth.decorators';
import {
  chunkQuerySchema,
  completeBodySchema,
  downloadQuerySchema,
  fileTargetSchema,
  listQuerySchema,
  lockSchema,
  aclTargetSchema,
  setAclSchema,
  unlockSchema,
  uploadIdParamSchema,
  uploadInitSchema,
} from './file.schemas';
import type { FileTarget, ListQuery, UploadInitInput } from './file.schemas';

/** 分片 body 硬上限：单片最大 16 MiB，多留 1 KiB 让 service 给出精确错误 */
const RAW_LIMIT = MAX_CHUNK_BYTES + 1024;

/**
 * file 域控制器 —— 契约 docs/05-API契约.md 第 6 节。
 *
 * 分片 body：走原始流读取（`application/octet-stream` 不会被 Nest 默认的
 * json/urlencoded body parser 消费，所以 req 流保持可读）。若上游已被解析成
 * Buffer 则直接复用，避免二次读取。
 */
@Controller('files')
export class FileController {
  constructor(
    private readonly service: FileService,
    private readonly storage: StorageService,
    private readonly prisma: PrismaService,
  ) {}

  // ------------------------------------------------------------------ 列目录
  @Get()
  list(@Ctx() ctx: AuthContext, @Query(new ZodPipe(listQuerySchema)) q: ListQuery) {
    return this.service.list(ctx, q);
  }

  // -------------------------------------------------------------- 分片上传
  @Post('upload/init')
  initUpload(@Ctx() ctx: AuthContext, @Body(new ZodPipe(uploadInitSchema)) body: UploadInitInput) {
    return this.service.initUpload(ctx, body);
  }

  @Put('upload/:uploadId/chunk')
  async putChunk(
    @Ctx() ctx: AuthContext,
    @Param(new ZodPipe(uploadIdParamSchema)) params: { uploadId: string },
    @Query(new ZodPipe(chunkQuerySchema)) q: { index: number },
    @Req() req: Request,
  ) {
    const body = await readRawBody(req, RAW_LIMIT);
    return this.service.putChunk(ctx, params.uploadId, q.index, body);
  }

  @Get('upload/:uploadId')
  status(@Ctx() ctx: AuthContext, @Param(new ZodPipe(uploadIdParamSchema)) params: { uploadId: string }) {
    return this.service.uploadStatus(ctx, params.uploadId);
  }

  @Post('upload/:uploadId/complete')
  complete(
    @Ctx() ctx: AuthContext,
    @Param(new ZodPipe(uploadIdParamSchema)) params: { uploadId: string },
    @Body(new ZodPipe(completeBodySchema)) body: { sha256?: string; mime?: string },
  ) {
    return this.service.completeUpload(ctx, params.uploadId, body);
  }

  @Delete('upload/:uploadId')
  abort(
    @Ctx() ctx: AuthContext,
    @Param(new ZodPipe(uploadIdParamSchema)) params: { uploadId: string },
  ) {
    return this.service.abortUpload(ctx, params.uploadId);
  }

  /** 兼容 ?uploadId= 形式的 abort */
  @Delete('upload')
  abortByQuery(
    @Ctx() ctx: AuthContext,
    @Query(new ZodPipe(uploadIdParamSchema)) params: { uploadId: string },
  ) {
    return this.service.abortUpload(ctx, params.uploadId);
  }

  // ------------------------------------------------------------ 文件夹权限
  /**
   * 文件夹权限。班长及以上可设 —— 班务区里哪些能给全班看、哪些只能班委看，
   * 是会变的，不该写死在代码里。
   *
   * 注意：`@RequireRole('class_admin')` 的守卫只判「任意工作区角色够不够」，
   * 不绑 classCode。班级归属必须在 service 里再核一次，否则 A 班班长能改 B 班。
   */
  @Get('acl')
  @RequireRole('class_admin')
  async listAcl(
    @Query(new ZodPipe(aclTargetSchema)) q: { classCode: string; space: FileSpace; path: string },
    @Ctx() ctx: AuthContext,
  ) {
    return { items: await listAcls(this.prisma, ctx, q.classCode, q.space as FileSpace) };
  }

  @Put('acl')
  @RequireRole('class_admin')
  async putAcl(
    @Body(new ZodPipe(setAclSchema)) body: { classCode: string; space: FileSpace; path: string; mode: 'open' | 'files-only' | 'officer-only' },
    @Ctx() ctx: AuthContext,
  ) {
    return setAcl(this.prisma, ctx, body.classCode, body.space as FileSpace, body.path, body.mode);
  }

  @Delete('acl')
  @RequireRole('class_admin')
  async deleteAcl(
    @Query(new ZodPipe(aclTargetSchema)) q: { classCode: string; space: FileSpace; path: string },
    @Ctx() ctx: AuthContext,
  ) {
    await clearAcl(this.prisma, ctx, q.classCode, q.space as FileSpace, q.path);
    return { ok: true };
  }

  // -------------------------------------------------------------------- 下载
  /**
   * 本地存储模式的「预签名」下载端点。
   * MinIO 模式不会走到这里（presignedGet 直接返回 MinIO 的真实预签名 URL）。
   * 鉴权靠 HMAC 签名 + 有效期，等价于 S3 预签名语义，因此 @Public
   * —— 没有它，`<a href>` / `<img src>` 打不开直链。
   */
  @Public()
  @Get('raw')
  async raw(
    @Query('k') key: string,
    @Query('e') exp: string,
    @Query('s') sig: string,
    @Query('n') name: string,
    @Query('i') inline: string,
    @Query('m') mime: string,
    @Res() res: Response,
  ) {
    /**
     * 签名覆盖 `inline` / `mime` / `name` 三项（安全审查 C1）。
     *
     * 任何一项被篡改都会让 HMAC 不匹配 —— 于是"上传 html 再以内联
     * text/html 打开"这条同源 XSS 路径被堵死。
     * 下面写响应头**只用签名解出的值**，不再回头读 query。
     */
    const full = this.storage.verifyLocal(
      key ?? '',
      exp ?? '',
      sig ?? '',
      inline === '1',
      mime ?? '',
      name ?? '',
    );

    const file = await this.storage.openLocal(key);
    if (!file) throw new BadRequestException({ code: 'not_found', message: '对象不存在' });

    // 头里不能出现非 ASCII：文件名走 RFC5987 编码，filename= 只放 ASCII 兜底
    const fallback = 'download';
    const encodedName = encodeURIComponent(full.name || fallback);
    const disposition = full.inline ? 'inline' : 'attachment';
    res.setHeader('Content-Type', full.mime || 'application/octet-stream');
    res.setHeader('Content-Length', String(file.size));
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodedName}`,
    );
    res.setHeader('Cache-Control', 'private, max-age=300');

    /**
     * 三道防御性响应头 —— 即使将来有人再引入一个内容可控的路径，
     * 也不至于变成"在站内执行任意脚本"：
     *
     *   · `nosniff`：禁止浏览器把声明的类型猜成别的（防"octet-stream 被当 html"）
     *   · `CSP: sandbox`：即便真是 html，也运行在无脚本、无同源、无 cookie 的沙箱里
     *   · `CORP: same-origin`：别的站点不能把这里的响应当资源引用
     */
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

    /**
     * 下载对象可能被并发替换/清理（云盘转存会删本地），或者客户端中断。
     * 裸 `.pipe(res)` 时源流的 `error` 没人接，会冒成未捕获异常；这里交给
     * pipeline 收尾，错误时直接断开响应（响应头已发出，不能再写 JSON）。
     */
    try {
      await pipeline(file.stream, res);
    } catch {
      if (!res.writableEnded) res.destroy();
    }
  }

  @Get('download')
  @Header('Cache-Control', 'no-store')
  async download(
    @Ctx() ctx: AuthContext,
    @Query(new ZodPipe(downloadQuerySchema))
    q: { classCode: string; space: 'admin' | 'public' | 'personal'; path: string; inline?: '0' | '1' },
    @Res() res: Response,
  ): Promise<void> {
    const { url } = await this.service.buildDownloadUrl(ctx, q);
    res.redirect(302, url);
  }

  /**
   * GET /files/download-url —— 只返回直链，不重定向。
   *
   * 与上面 `download` 的区别只有一个：**不 302**。
   *
   * 为什么需要它：移动端（Android WebView / iOS 主屏 PWA）里前端惯用的
   * `fetch → blob → URL.createObjectURL → <a download>` 是静默失败的
   * （WebView 只接管真实网络请求触发的下载，`blob:` URL 不产生请求，
   * `DownloadListener` 收不到回调）。所以移动端要拿到一个真实 http 链接
   * 直接丢给 `<a href>` 或交给原生下载器。
   *
   * 而 `download` 的 302 目标本身就是免鉴权直链（MinIO 预签名 / 本地 HMAC 签名），
   * 前端跟着 302 走一遍纯属浪费 —— 拿不到那个 URL 才是问题。
   *
   * 返回的 `url` 可能是：
   *   · 绝对 URL（MinIO 预签名、联通云盘 CDN）→ 直接用
   *   · 以 `/` 开头（本地存储模式的 `/api/files/raw?...`）→ 前端补 origin
   * 前端统一用 `resolveDownloadUrl()` 处理，见 `apps/web/src/lib/download.ts`。
   */
  @Get('download-url')
  @Header('Cache-Control', 'no-store')
  async downloadUrl(
    @Ctx() ctx: AuthContext,
    @Query(new ZodPipe(downloadQuerySchema))
    q: { classCode: string; space: 'admin' | 'public' | 'personal'; path: string; inline?: '0' | '1' },
  ) {
    const { url, name, mime, expiresIn } = await this.service.buildDownloadUrl(ctx, q);
    return {
      url,
      name,
      mime,
      /** 秒；0 表示链接不过期（联通云盘 CDN 直链） */
      expiresIn,
    };
  }

  // -------------------------------------------------------------- 软删 / mkdir
  @Delete()
  softDelete(@Ctx() ctx: AuthContext, @Query(new ZodPipe(fileTargetSchema)) q: FileTarget) {
    return this.service.softDelete(ctx, q);
  }

  @Post('mkdir')
  mkdir(@Ctx() ctx: AuthContext, @Body(new ZodPipe(fileTargetSchema)) body: FileTarget) {
    return this.service.mkdir(ctx, body);
  }

  // ------------------------------------------------------------------ 编辑锁
  @Post('lock')
  lock(
    @Ctx() ctx: AuthContext,
    @Body(new ZodPipe(lockSchema)) body: FileTarget & { ttlMin?: number },
  ) {
    return this.service.lock(ctx, body);
  }

  @Post('lock/heartbeat')
  heartbeat(@Ctx() ctx: AuthContext, @Body(new ZodPipe(fileTargetSchema)) body: FileTarget) {
    return this.service.heartbeat(ctx, body);
  }

  @Delete('lock')
  unlock(
    @Ctx() ctx: AuthContext,
    @Query(new ZodPipe(unlockSchema)) q: FileTarget & { force?: boolean },
  ) {
    return this.service.unlock(ctx, q);
  }

  // -------------------------------------------------------------------- 版本
  @Get('versions')
  versions(@Ctx() ctx: AuthContext, @Query(new ZodPipe(fileTargetSchema)) q: FileTarget) {
    return this.service.versions(ctx, q);
  }
}

/** 读原始二进制 body，带硬上限；已被解析成 Buffer 时直接复用 */
async function readRawBody(req: Request, limit: number): Promise<Buffer> {
  const maybe = (req as Request & { body?: unknown }).body;
  if (Buffer.isBuffer(maybe)) {
    if (maybe.length > limit) {
      throw new PayloadTooLargeException({ code: 'chunk_too_large', message: `单片最多 ${MAX_CHUNK_BYTES} 字节` });
    }
    return maybe;
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > limit) {
      throw new PayloadTooLargeException({ code: 'chunk_too_large', message: `单片最多 ${MAX_CHUNK_BYTES} 字节` });
    }
    chunks.push(buf);
  }
  if (total === 0) {
    throw new BadRequestException({
      code: 'empty_chunk',
      message: '未收到分片内容，请以原始二进制 body（Content-Type: application/octet-stream）上传',
    });
  }
  return Buffer.concat(chunks);
}
