import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { envSampleSchema, presenceReportSchema } from '@classplus/shared';
import type { AuthContext, EnvSample, PresenceReport } from '@classplus/shared';
import { Ctx, RequireRole } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { PresenceService } from './presence.service';

/**
 * 到场证据端点。
 *
 * 权限分两档，别混：
 *   · `windows` / `report` / `status` —— **本人**，登录即可。
 *     注意这里不能挂 `@RequireRole`：普通学生也要采、也要报、
 *     也要看自己的置信度，挂了就把功能锁死给班委了。
 *   · `roster` —— 班委（`class_officer`），看全班谁到了。
 *
 * 路径前缀 `checkin/presence` 与既有 `checkin/*` 同域，
 * 但**必须是独立 controller**：`CheckinController` 已经有
 * `@Get(':id')` 这类通配路由，把 presence 塞进去会被吃掉（同 notices 的坑）。
 */
@Controller('checkin/presence')
export class PresenceController {
  constructor(private readonly presence: PresenceService) {}

  /** GET /checkin/presence/windows —— 客户端据此决定何时开始/停止采集 */
  @Get('windows')
  windows(@Ctx() ctx: AuthContext) {
    return this.presence.windows(ctx);
  }

  /** POST /checkin/presence —— 聚合上报（客户端每 2 分钟一次） */
  @Post()
  report(
    @Body(new ZodPipe(presenceReportSchema)) body: PresenceReport,
    @Ctx() ctx: AuthContext,
  ) {
    return this.presence.report(ctx, body);
  }

  /**
   * POST /checkin/presence/env —— 打卡瞬间的环境指纹（静默采集）。
   *
   * 必须声明在 `@Get('status')` 之类的具体路由附近，不要放进会被通配吞掉的位置。
   */
  @Post('env')
  envSample(
    @Body(new ZodPipe(envSampleSchema)) body: EnvSample,
    @Ctx() ctx: AuthContext,
  ) {
    return this.presence.envSample(ctx, body);
  }

  /** GET /checkin/presence/status?activityId=&windowKind= —— 签到页的"检测到你在教室" */
  @Get('status')
  status(
    @Query('activityId') activityId: string,
    @Query('windowKind') windowKind: string,
    @Ctx() ctx: AuthContext,
  ) {
    return this.presence.status(ctx, activityId ?? '', windowKind === 'out' ? 'out' : 'in');
  }

  /** GET /checkin/presence/roster?activityId= —— 班委看全班到场证据 */
  @Get('roster')
  @RequireRole('class_officer')
  roster(@Query('activityId') activityId: string, @Ctx() ctx: AuthContext) {
    return this.presence.roster(activityId ?? '', ctx);
  }
}
