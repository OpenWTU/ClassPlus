import { Body, Controller, Get, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { manualMarkSchema } from '@classplus/shared';
import type { AuthContext } from '@classplus/shared';
import { Ctx, Public, RequireRole } from '../../common/auth.decorators';
import { issuePersonalCode } from './checkin.personal-code';
import { ZodPipe } from '../../common/zod.pipe';
import { DownloadTicketService } from '../download/download-ticket.service';
import {
  batchMarkSchema,
  mineQuerySchema,
  todoQuerySchema,
  overrideRequestSchema,
  overrideSchema,
  overridesQuerySchema,
  reviewDecisionSchema,
  scanTicketSchema,
  selfCheckinSchema,
} from './checkin.dto';
import type {
  BatchMarkInput,
  ManualMarkInput,
  MineQuery,
  TodoQuery,
  OverrideInput,
  OverrideRequestInput,
  OverridesQuery,
  RequestMeta,
  ReviewInput,
  ScanTicketInput,
  SelfCheckinInput,
} from './checkin.dto';
import { CheckinService, XLSX_MIME } from './checkin.service';

function requestMeta(req: Request): RequestMeta {
  const forwarded = req.headers['x-forwarded-for'];
  const ip =
    (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : undefined) ||
    req.ip ||
    req.socket?.remoteAddress;
  const ua = req.headers['user-agent'];
  return { ip, userAgent: typeof ua === 'string' ? ua : undefined };
}

/**
 * 签到域挂在 `/activities/:id` 下的接口（契约 §3）。
 * 与活动域共用路径前缀但用不同子路径，互不遮挡。
 */
@Controller('activities')
export class CheckinController {
  constructor(
    private readonly checkins: CheckinService,
    /** 考勤 Excel「导出后直链下载」用（见 exportXlsx 的 as=url 分支） */
    private readonly tickets: DownloadTicketService,
  ) {}

  /**
   * POST /activities/:id/checkin —— 自助签到/签退
   * body 可带 `direction:'out'`、`lat/lng/accuracy`（定位围栏）
   */
  @Post(':id/checkin')
  checkin(
    @Param('id') id: string,
    @Body(new ZodPipe(selfCheckinSchema)) dto: SelfCheckinInput,
    @Ctx() ctx: AuthContext,
    @Req() req: Request,
  ) {
    return this.checkins.selfCheckin(id, dto, ctx, requestMeta(req));
  }

  /**
   * POST /activities/:id/checkin-ticket —— 外部浏览器扫码落地时换取登录缓冲票据。
   * 不要求登录（微信/QQ/浏览器首开还没有身份）；原码必须当下有效，票据 5 分钟单人一次。
   */
  @Public()
  @Post(':id/checkin-ticket')
  checkinTicket(
    @Param('id') id: string,
    @Body(new ZodPipe(scanTicketSchema)) dto: ScanTicketInput,
  ) {
    return this.checkins.exchangeScanTicket(id, dto);
  }

  /** POST /activities/:id/checkin/manual —— 班委代签/改判 */
  @Post(':id/checkin/manual')
  @RequireRole('class_officer')
  manual(
    @Param('id') id: string,
    @Body(new ZodPipe(manualMarkSchema)) dto: ManualMarkInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.checkins.manualMark(id, dto, ctx);
  }

  /**
   * PATCH /activities/:id/checkins/:rid —— 改判（契约 A1）
   * 只改 `status` / `remark`；签到时间与方式一个字都不动。
   */
  @Patch(':id/checkins/:rid')
  @RequireRole('class_officer')
  override(
    @Param('id') id: string,
    @Param('rid') rid: string,
    @Body(new ZodPipe(overrideSchema)) dto: OverrideInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.checkins.override(id, rid, dto, ctx);
  }

  /** POST /activities/:id/checkins/batch —— 批量代签（契约 A2），逐人独立 */
  @Post(':id/checkins/batch')
  @RequireRole('class_officer')
  batch(
    @Param('id') id: string,
    @Body(new ZodPipe(batchMarkSchema)) dto: BatchMarkInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.checkins.batchMark(id, dto, ctx);
  }

  /** POST /activities/:id/overrides —— 补签申请（契约 A3，学生或班委） */
  @Post(':id/overrides')
  submitOverride(
    @Param('id') id: string,
    @Body(new ZodPipe(overrideRequestSchema)) dto: OverrideRequestInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.checkins.requestOverride(id, dto, ctx);
  }

  /** GET /activities/:id/overrides —— 补签申请列表（班委，默认 pending） */
  @Get(':id/overrides')
  @RequireRole('class_officer')
  listOverrides(
    @Param('id') id: string,
    @Query(new ZodPipe(overridesQuerySchema)) query: OverridesQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.checkins.listOverrides(id, query, ctx);
  }

  /** GET /activities/:id/risks —— 风险线索（班委，契约 A7） */
  @Get(':id/risks')
  @RequireRole('class_officer')
  risks(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.checkins.risks(id, ctx);
  }

  /** GET /activities/:id/checkins —— 明细（应到人员全量，未签到补 absent，带审批态） */
  @Get(':id/checkins')
  @RequireRole('class_officer')
  list(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.checkins.listCheckins(id, ctx);
  }

  /** POST /activities/:id/checkins/:rid/review —— 审批四态（契约 §3） */
  @Post(':id/checkins/:rid/review')
  @RequireRole('class_officer')
  review(
    @Param('id') id: string,
    @Param('rid') rid: string,
    @Body(new ZodPipe(reviewDecisionSchema)) dto: ReviewInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.checkins.review(id, rid, dto, ctx);
  }

  /** GET /activities/:id/live —— 大屏快照（契约 §4，30 秒轮换一次性码） */
  @Get(':id/live')
  @RequireRole('class_officer')
  live(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.checkins.live(id, ctx);
  }

  /**
   * GET /activities/:id/export.xlsx —— 考勤 Excel 导出（exceljs）
   *
   * 两种返回形态，由 `?as=` 决定：
   *
   *   · 不带 / `as=file`  → 直接吐二进制（老行为，桌面浏览器 / curl 用）
   *   · `as=url`          → 生成一次 xlsx，签发票据，返回
   *                          `{ url, name, expiresAt }`，前端拿 url 去 `<a href>`
   *
   * 为什么必须有 `as=url`：
   *   Android WebView 与 iOS 主屏 PWA 上，前端惯用的
   *   `URL.createObjectURL(blob) + <a download>` 是**静默失败**的
   *   —— 不报错、不落盘。WebView 只接管真实网络请求的下载，
   *   `blob:` URL 不产生请求，`DownloadListener` 收不到任何回调。
   *   所以移动端必须拿一个真实的 http 链接让平台去下。
   *
   *   xlsx 是动态生成的，不在对象存储里，因此不能像班务文件那样直接
   *   用 MinIO 预签名 URL，得走内存票据（见 DownloadTicketService）。
   */
  @Get(':id/export.xlsx')
  @RequireRole('class_officer')
  async exportXlsx(
    @Param('id') id: string,
    @Query('as') as: string | undefined,
    @Ctx() ctx: AuthContext,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.checkins.exportXlsx(id, ctx);

    if (as === 'url') {
      // 不缓存：每次导出都是一份新票据，缓存住反而会拿到过期的
      res.setHeader('Cache-Control', 'no-store');
      const { token, expiresAt } = this.tickets.issue(buffer, filename, XLSX_MIME);
      // 这里必须手工 res.json，不能用 @Res({passthrough:true}) + return：
      // Nest 的 passthrough 会把返回值交给默认序列化，而 Buffer 在它眼里是
      // object → 走 response.json() → 变成 {"type":"Buffer","data":[...]}，
      // 二进制分支就彻底坏了。所以本方法全程手动写响应。
      res.json({
        url: `/api/download/${token}`,
        name: filename,
        bytes: buffer.length,
        expiresAt,
      });
      return;
    }

    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="checkin-${id}.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
  }
}

/** 我的签到记录：`/checkin/mine` */
@Controller('checkin')
export class MyCheckinController {
  constructor(private readonly checkins: CheckinService) {}

  @Get('mine')
  mine(@Query(new ZodPipe(mineQuerySchema)) query: MineQuery, @Ctx() ctx: AuthContext) {
    return this.checkins.mine(ctx, query);
  }

  /**
   * GET /api/checkin/todo —— 签到页极简模式的快照（学生本人视角，登录即可）
   *
   * 一次返回「我现在该签什么」：相位、该点的按钮、要什么凭证、我签过没有、下一个开放时间。
   * 相位由服务端推导（前端不再自己算），学生视角不含 passcode。
   * 不加 `@RequireRole`：班委/学生都能看自己的待签事项，与 `/checkin/mine` 同权限。
   */
  @Get('todo')
  todo(
    @Query(new ZodPipe(todoQuerySchema)) query: TodoQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.checkins.todo(ctx, query.classCode);
  }

  /**
   * GET /api/checkin/my-code —— 我的个人反向码（学生本人）
   *
   * 学生出示、班委扫，用于「学生手机没电/不会操作」时由班委代登记。
   * 令牌 30 秒轮换，自包含签名，服务端不需要存库也不需要反查。
   * 前端应按 `windowSeconds` 定时刷新，并在 `expiresAt` 后立即换新。
   */
  @Get('my-code')
  myCode(@Ctx() ctx: AuthContext) {
    const code = issuePersonalCode(ctx.user.sno);
    return {
      sno: ctx.user.sno,
      name: ctx.user.name,
      token: code.token,
      expiresAt: code.expiresAt,
      windowSeconds: code.windowSeconds,
      /** 这个码只能由班委扫（服务端强制 assertOfficer），界面上要写清楚 */
      scannedBy: 'officer' as const,
    };
  }
}
