import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import type { AuthContext, PendingNoticesQuery } from '@classplus/shared';
import { pendingNoticesQuerySchema } from '@classplus/shared';
import { Ctx, RequireRole } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import {
  createNoticeSchema,
  listNoticesQuerySchema,
  markReadSchema,
  noticeWriteQuerySchema,
  unreadCountQuerySchema,
  updateNoticeSchema,
} from './notice.dto';
import type {
  CreateNoticeInput,
  ListNoticesQuery,
  MarkReadInput,
  NoticeWriteQuery,
  UnreadCountQuery,
  UpdateNoticeInput,
} from './notice.dto';
import { NoticeService } from './notice.service';

/**
 * 通知域接口（契约 §7）。
 *
 * 声明顺序有讲究：`GET /notices/unread-count` 必须排在 `GET /notices/:id` 之前，
 * 否则会被 `:id` 路由吃掉（Nest 按声明顺序匹配）。
 *
 * 权限：POST 挂 `@RequireRole('class_officer')`，其余写操作不挂守卫 ——
 * 契约允许「作者 或 class_admin」，作者可能已经降职为普通学生，
 * 守卫的「任意工作区角色」只会误伤，真正的判定放在 service 里逐条核。
 */
@Controller('notices')
export class NoticeController {
  constructor(private readonly notices: NoticeService) {}

  /** GET /notices?classCode&category&q&page&size —— 置顶优先，再按发布时间倒序 */
  @Get()
  list(@Query(new ZodPipe(listNoticesQuerySchema)) query: ListNoticesQuery, @Ctx() ctx: AuthContext) {
    return this.notices.list(query, ctx);
  }

  /** GET /notices/unread-count?classCode= → {count}（底栏红点） */
  @Get('unread-count')
  unreadCount(@Query(new ZodPipe(unreadCountQuerySchema)) query: UnreadCountQuery, @Ctx() ctx: AuthContext) {
    return this.notices.unreadCount(query.classCode, ctx);
  }

  /**
   * GET /notices/pending?since=&classCode=&limit= —— 手机端增量拉取。
   *
   * ⚠️ **声明顺序**：必须排在 `@Get(':id')` 之前，否则会被 `:id` 吃掉
   * （`unread-count` 当年就踩过这个坑，见文件头注释）。
   *
   * 语义要点（详见 service 的 `pending()`）：
   *   · `since` 为 0/缺省 = 首装 → 只回游标、不弹历史
   *   · `cursor.maxId` 是客户端下次要带的 `since`
   *   · `items` 只给正文前 80 字，不下发 `content`
   */
  @Get('pending')
  pending(
    @Query(new ZodPipe(pendingNoticesQuerySchema)) query: PendingNoticesQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.notices.pending(query, ctx);
  }

  /** POST /notices?classCode= —— 发布即 published */
  @Post()
  @RequireRole('class_officer')
  create(
    @Body(new ZodPipe(createNoticeSchema)) dto: CreateNoticeInput,
    @Query(new ZodPipe(noticeWriteQuerySchema)) query: NoticeWriteQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.notices.create(dto, query.classCode, ctx);
  }

  /**
   * POST /notices/mark-read —— 批量标记已读。
   *
   * ⚠️ 必须声明在 `@Get(':id')` **之前**；虽然这里是 POST 不会与 GET 冲突，
   * 但与 `pending` 同理，放在前面读代码时更一目了然。
   *
   * 场景：用户点开一条通知，客户端调用它把"到这一条为止"的都标已读。
   */
  @Post('mark-read')
  markRead(
    @Body(new ZodPipe(markReadSchema)) dto: MarkReadInput,
    @Query(new ZodPipe(noticeWriteQuerySchema)) query: NoticeWriteQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.notices.markRead(dto, query.classCode, ctx);
  }

  /** GET /notices/:id —— 详情，同时幂等写已读回执 */
  @Get(':id')
  detail(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.notices.detail(id, ctx);
  }

  /** PATCH /notices/:id —— 作者 或 class_admin */
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(updateNoticeSchema)) dto: UpdateNoticeInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.notices.update(id, dto, ctx);
  }

  /** DELETE /notices/:id —— 作者 或 class_admin，软删 */
  @Delete(':id')
  remove(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.notices.remove(id, ctx);
  }

  /** GET /notices/:id/reads —— 已读/未读名单（班委） */
  @Get(':id/reads')
  @RequireRole('class_officer')
  reads(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.notices.reads(id, ctx);
  }
}
