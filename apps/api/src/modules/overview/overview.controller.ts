import { Controller, Get, Query } from '@nestjs/common';
import { Ctx } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import type { AuthContext } from '@classplus/shared';
import { OverviewService } from './overview.service';
import {
  digestQuerySchema,
  meAttendanceQuerySchema,
  overviewQuerySchema,
  type DigestQuery,
  type MeAttendanceQuery,
  type OverviewQuery,
} from './overview.dto';

/**
 * 跨活动的聚合视图（契约 A8、A9）。
 *
 * 权限不挂在路由装饰器上：`/overview` 需要「该班班委」、`/me/attendance` 只要
 * 「该班成员」，两者粒度不同，而全局守卫只能判「任意工作区最大秩」。
 * 真正的判定在 service 里（`assertOfficer` / `assertMember`），这里只声明形状。
 */
@Controller()
export class OverviewController {
  constructor(private readonly overviews: OverviewService) {}

  /** GET /api/overview?classCode=20260001 —— 管理总览 */
  @Get('overview')
  overview(
    @Query(new ZodPipe(overviewQuerySchema)) query: OverviewQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.overviews.overview(query, ctx);
  }


  /** GET /api/overview/digest?classCode=20260001&days=7 —— 周期复盘报告 */
  @Get('overview/digest')
  digest(
    @Query(new ZodPipe(digestQuerySchema)) query: DigestQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.overviews.digest(query, ctx);
  }

  /** GET /api/overview/cross-class —— 跨班 / 辅导员聚合总览 */
  @Get('overview/cross-class')
  crossClass(@Ctx() ctx: AuthContext) {
    return this.overviews.crossClass(ctx);
  }

  /** GET /api/me/attendance?classCode= —— 我的出勤率（学生本人） */
  @Get('me/attendance')
  meAttendance(
    @Query(new ZodPipe(meAttendanceQuerySchema)) query: MeAttendanceQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.overviews.meAttendance(query, ctx);
  }
}