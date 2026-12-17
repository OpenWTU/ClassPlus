import { Body, Controller, Get, Headers, HttpException, HttpStatus, Ip, Post, Query } from '@nestjs/common';
import {
  appLogBatchSchema,
  APP_VERSION_HEADER,
  latestReleaseQuerySchema,
} from '@classplus/shared';
import type { AppLogBatch, AuthContext, LatestReleaseQuery } from '@classplus/shared';
import { Ctx, Public } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { AppService } from './app.service';
import { RateLimiter } from '../../common/rate-limit';

/**
 * App 支撑端点。
 *
 * 三个接口的鉴权策略不同，各有理由：
 *
 * | 端点 | 鉴权 | 为什么 |
 * |---|---|---|
 * | `GET /app/config` | **@Public** | App 启动第一件事就是拉它，那时可能还没登录（首装）；它不含任何隐私数据 |
 * | `GET /app/release/latest` | **@Public** | 同上；版本号/下载地址本来就是公开信息 |
 * | `POST /app/log` | 需要登录（有则记人） | 日志里可能有 URL，记上是谁提的更好排障；但**未登录也收**，见下 |
 *
 * `POST /app/log` 用的是 `@Public` + 手动取 ctx：崩溃往往发生在登录页
 * （登录还没完成就崩了），这时要求 Bearer 会导致最关键的日志收不到。
 */
@Controller('app')
export class AppController {
  /**
   * 日志接口是公开写接口，必须有上限：否则任意来源都能无限灌库（单请求最多 20 条），
   * 14 天保留期内足以把磁盘写满。按 IP 做进程内限流（与登录限流同一实现）。
   * 班级 NAT 出口共享 IP，所以给得比较宽：每分钟 60 次批量上报足够崩溃循环排障。
   */
  private readonly logLimiter = new RateLimiter();
  private static readonly LOG_RULE = { windowMs: 60_000, max: 60 };
  /** 与设计文档一致：同一 deviceId 一分钟最多一次批量上报（客户端可重试但不得刷屏） */
  private static readonly LOG_DEVICE_RULE = { windowMs: 60_000, max: 1 };

  constructor(private readonly appService: AppService) {}

  /** GET /app/config —— 遥控开关 */
  @Public()
  @Get('config')
  config() {
    return this.appService.config();
  }

  /**
   * GET /app/release/latest?platform=android&versionCode=36
   *
   * `deviceId` 走 query 而不是 header：它要参与灰度分桶，
   * 放在 query 里便于排查"这个设备为什么没收到更新"。
   */
  @Public()
  @Get('release/latest')
  latest(
    @Query(new ZodPipe(latestReleaseQuerySchema)) query: LatestReleaseQuery,
    @Query('deviceId') deviceId?: string,
  ) {
    return this.appService.latestRelease(query, deviceId);
  }

  /**
   * POST /app/log —— 单条或批量（≤20 条）。
   *
   * `@Public`：崩溃常发生在登录完成之前，那时没有 token。
   * 有 token 时 `ctx` 会是 null（Public 跳过鉴权），所以人是谁
   * 由客户端在 payload 里带 `deviceId`，服务端按设备反查 —— 见下。
   */
  @Public()
  @Post('log')
  async log(
    @Body(new ZodPipe(appLogBatchSchema)) batch: AppLogBatch,
    @Ctx() ctx: AuthContext | undefined,
    @Headers(APP_VERSION_HEADER) versionHeader?: string,
    @Ip() ip?: string,
  ) {
    /**
     * `@Public` 路由拿不到 `AuthContext`（守卫直接放行，`req.auth` 是 undefined）。
     * 这里不强行解 token —— 为一条日志做 JWT 解析不值得。
     * 排障时靠 `deviceId` + `hostKind` + 时间就能定位到人。
     */
    void ctx;
    void versionHeader;
    const key = `app-log:${ip ?? 'unknown'}`;
    const entries = 'entries' in batch ? batch.entries : [batch];
    // deviceId 是客户端自报的，只作为在 IP 桶之上的第二层限制，不替代 IP 桶
    const deviceKeys = [
      ...new Set(
        entries
          .map((e) => e.deviceId?.trim())
          .filter((d): d is string => typeof d === 'string' && d.length > 0),
      ),
    ].map((d) => `app-log:dev:${d}`);
    if (
      this.logLimiter.exceeded(key, AppController.LOG_RULE) ||
      deviceKeys.some((k) => this.logLimiter.exceeded(k, AppController.LOG_DEVICE_RULE))
    ) {
      throw new HttpException(
        { code: 'too_many_requests', message: '日志上报过于频繁，请稍后再试' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.logLimiter.hit(key, AppController.LOG_RULE);
    for (const k of deviceKeys) this.logLimiter.hit(k, AppController.LOG_DEVICE_RULE);
    return this.appService.writeLogs(batch, null);
  }
}