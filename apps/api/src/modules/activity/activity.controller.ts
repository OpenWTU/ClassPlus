import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  createActivitySchema,
  duplicateActivitySchema,
  updateActivityStatusSchema,
} from '@classplus/shared';
import type { AuthContext, CreateActivityInput, DuplicateActivityInput } from '@classplus/shared';
import { Ctx, RequireRole } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { listActivitiesQuerySchema, updateActivitySchema } from './activity.dto';
import type { ListActivitiesQuery, UpdateActivityInput } from './activity.dto';
import { ActivityService } from './activity.service';

/**
 * 活动域接口（契约 §2）。
 *
 * 写操作统一 `@RequireRole('class_officer')` —— **包括删除**（2026-12-06 改）：
 * 班委能操作所有内容，只有「任命班委 / 成员增删改」才需要 class_admin。
 * 守卫只能判「任意工作区角色」，真正的班级范围在 `ActivityService.assertXxx` 里再核一次。
 */
@Controller('activities')
export class ActivityController {
  constructor(private readonly activities: ActivityService) {}

  /** GET /activities?classCode&status&from&to&page&size&q */
  @Get()
  list(
    @Query(new ZodPipe(listActivitiesQuerySchema)) query: ListActivitiesQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.activities.list(query, ctx);
  }

  /** POST /activities */
  @Post()
  @RequireRole('class_officer')
  create(
    @Body(new ZodPipe(createActivitySchema)) dto: CreateActivityInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.activities.create(dto, ctx);
  }

  /** GET /activities/:id → 详情 + stats/groups/myCheckin */
  @Get(':id')
  detail(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.activities.detail(id, ctx);
  }

  /** PATCH /activities/:id */
  @Patch(':id')
  @RequireRole('class_officer')
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(updateActivitySchema)) dto: UpdateActivityInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.activities.update(id, dto, ctx);
  }

  /** PATCH /activities/:id/status → 合法流转校验 */
  @Patch(':id/status')
  @RequireRole('class_officer')
  setStatus(
    @Param('id') id: string,
    @Body(new ZodPipe(updateActivityStatusSchema)) body: { status: string },
    @Ctx() ctx: AuthContext,
  ) {
    return this.activities.setStatus(id, body.status, ctx);
  }

  /**
   * POST /activities/:id/duplicate → 201 {id, title, status}
   * 「再来一次」式复用：只搬配置（标题/类型/说明/签到策略/计分策略），时间整体后移 7 天，
   * 新 code、落 draft；签到记录/报名组别/积分一条都不复制。
   */
  @Post(':id/duplicate')
  @RequireRole('class_officer')
  duplicate(
    @Param('id') id: string,
    @Body(new ZodPipe(duplicateActivitySchema)) body: DuplicateActivityInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.activities.duplicate(id, ctx, body);
  }

  /** GET /activities/:id/qrcode → {token, expiresAt, svg} */
  @Get(':id/qrcode')
  @RequireRole('class_officer')
  qrcode(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.activities.issueQrCode(id, ctx);
  }

  /** DELETE /activities/:id → 软删（置 cancelled） */
  @Delete(':id')
  @RequireRole('class_officer')
  remove(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.activities.remove(id, ctx);
  }
}
