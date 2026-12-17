import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import type { AuthContext } from '@classplus/shared';
import { Ctx, RequireRole } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { bigId } from '../../common/access';
import {
  createLeaveSchema,
  leaveActionSchema,
  leaveCreateQuerySchema,
  leaveListQuerySchema,
  ledgerQuerySchema,
  manualQuerySchema,
  manualScoreSchema,
  scoreMeQuerySchema,
} from './dto';
import type {
  CreateLeaveBody,
  LeaveActionBody,
  LeaveCreateQuery,
  LeaveListQuery,
  LedgerQuery,
  ManualQuery,
  ManualScoreBody,
  ScoreMeQuery,
} from './dto';
import { LeaveService } from './leave.service';
import { ScoreService } from './score.service';
import { SettleService } from './settle.service';

/** 积分与请假域路由（契约 §5） */
@Controller()
export class ScoreController {
  constructor(
    private readonly score: ScoreService,
    private readonly settle: SettleService,
    private readonly leave: LeaveService,
  ) {}

  // ---------------------------------------------------------------- 积分

  @Get('score/me')
  me(@Query(new ZodPipe(scoreMeQuerySchema)) q: ScoreMeQuery, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.score.me(q, ctx);
  }

  @Get('score/ledger')
  ledger(@Query(new ZodPipe(ledgerQuerySchema)) q: LedgerQuery, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.score.ledger(q, ctx);
  }

  @Post('score/entries')
  @RequireRole('class_officer')
  createEntry(
    @Body(new ZodPipe(manualScoreSchema)) body: ManualScoreBody,
    @Query(new ZodPipe(manualQuerySchema)) q: ManualQuery,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.score.manualEntry(body, q.classCode, ctx);
  }

  @Post('score/entries/:id/void')
  @RequireRole('class_officer')
  voidEntry(@Param('id') id: string, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.score.voidEntry(bigId(id, 'entryId'), ctx);
  }

  // ---------------------------------------------------------------- 结算

  /** GET /score/ranking —— 班级排名（同学只看前 10 + 自己） */
  @Get('score/ranking')
  ranking(
    @Query(new ZodPipe(leaveCreateQuerySchema)) q: LeaveCreateQuery,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.score.ranking(q, ctx);
  }

  /** GET /score/settle-overview —— 结算中心：所有已结束活动的结算状态 */
  @Get('score/settle-overview')
  settleOverview(
    @Query(new ZodPipe(leaveCreateQuerySchema)) q: LeaveCreateQuery,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.settle.overview(q.classCode, ctx);
  }

  @Get('activities/:id/settle-preview')
  @RequireRole('class_officer')
  preview(@Param('id') id: string, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.settle.preview(bigId(id, 'activityId'), ctx);
  }

  @Post('activities/:id/settle')
  @RequireRole('class_officer')
  settleOne(@Param('id') id: string, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.settle.settle(bigId(id, 'activityId'), ctx);
  }

  // ---------------------------------------------------------------- 请假

  @Get('leaves')
  listLeaves(@Query(new ZodPipe(leaveListQuerySchema)) q: LeaveListQuery, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.leave.list(q, ctx);
  }

  @Post('leaves')
  createLeave(
    @Body(new ZodPipe(createLeaveSchema)) body: CreateLeaveBody,
    @Query(new ZodPipe(leaveCreateQuerySchema)) q: LeaveCreateQuery,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.leave.create(body, q.classCode, ctx);
  }

  @Post('leaves/:id/action')
  leaveAction(
    @Param('id') id: string,
    @Body(new ZodPipe(leaveActionSchema)) body: LeaveActionBody,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.leave.action(bigId(id, 'leaveId'), body, ctx);
  }
}
