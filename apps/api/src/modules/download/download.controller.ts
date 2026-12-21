import { Controller, Get, Header, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../common/auth.decorators';
import { DownloadTicketService } from './download-ticket.service';

/**
 * 票据下载端点。
 *
 * ## 为什么是 @Public
 *
 * 票据本身就是凭证：24 字节随机 token + 120 秒有效期 + 只存在于本进程内存，
 * 猜不到、翻不出来。加 `@RequireRole` 反而会毁掉它的存在意义 ——
 * 这个端点就是给 `<a href>` / WebView 下载器直接 GET 的，
 * 它们带不上 `Authorization: Bearer`（浏览器地址栏跳转没有自定义头）。
 *
 * 这与 `file.controller.ts` 里 `@Get('raw')` 的 HMAC 预签名 URL 是同一个思路：
 * "短时效签名 = 授权"，而不是"session = 授权"。
 *
 * ## 安全边界
 *
 *   · 签发端（`export.xlsx?as=url`）仍然走完整的 JwtAuthGuard + RequireRole('class_officer')
 *     —— 谁有资格导出是鉴权时决定的，票据不改变这点
 *   · 票据绑定不了人（内存里没存 personSno），所以链接泄露 = 120 秒内谁都能下
 *     —— 对于"考勤 Excel"这个敏感级别，可接受；如果以后要下发更敏感的东西，
 *     必须在此处补 personSno 绑定（但目前没有这种需求）
 *   · `Cache-Control: no-store`，避免中间代理把带票据的 URL 落盘
 */
@Controller('download')
export class DownloadController {
  constructor(private readonly tickets: DownloadTicketService) {}

  /**
   * GET /api/download/:token
   *
   * 吐票据里的字节流。文件名用 RFC 5987 编码（`filename*`），
   * 因为签名里是中文名，而 `filename=` 只能放 ASCII。
   */
  @Public()
  @Get(':token')
  @Header('Cache-Control', 'no-store')
  async ticket(@Param('token') token: string, @Res() res: Response) {
    const t = await this.tickets.takeAsync(token);
    // ASCII 兜底名 + RFC5987 真实名，两个都给，兼容各种下载器
    const fallback = 'download';
    const encoded = encodeURIComponent(t.name);
    res.setHeader('Content-Type', t.mime);
    res.setHeader('Content-Length', String(t.body.length));
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
    );
    res.end(t.body);
  }
}