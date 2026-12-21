import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AuthContext } from '@classplus/shared';
import { Ctx, Public, RequireRole } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import {
  classQuerySchema,
  createChangeSchema,
  createSlotSchema,
  putPeriodsSchema,
  putTermSchema,
  updateSlotSchema,
  weekQuerySchema,
} from './timetable.dto';
import type {
  ClassQuery,
  CreateChangeInput,
  CreateSlotInput,
  PutPeriodsInput,
  PutTermInput,
  UpdateSlotInput,
  WeekQuery,
} from './timetable.dto';
import { TimetableService } from './timetable.service';

/**
 * 课表域接口（契约 §9）。
 *
 * 写操作统一 `@RequireRole('class_officer')`；守卫只能判「任意工作区角色」，
 * 真正的班级范围在 `TimetableService.assertOfficer/assertMember` 里再核一次。
 */
@Controller('timetable')
export class TimetableController {
  constructor(private readonly timetable: TimetableService) {}

  /** GET /timetable?classCode&week —— 整周课表（week 缺省按当前教学周） */
  @Get()
  week(@Query(new ZodPipe(weekQuerySchema)) query: WeekQuery, @Ctx() ctx: AuthContext) {
    return this.timetable.week(query, ctx);
  }

  /** GET /timetable/today —— 今日课程 + 下一节课 + 调课覆盖（必须排在带参数的路由之前） */
  @Get('today')
  today(@Query(new ZodPipe(classQuerySchema)) query: ClassQuery, @Ctx() ctx: AuthContext) {
    return this.timetable.today(query, ctx);
  }


  /** GET /timetable/ics-link —— 获取当前班级的只读 .ics 订阅链接 */
  @Get('ics-link')
  icsLink(@Query(new ZodPipe(classQuerySchema)) query: ClassQuery, @Ctx() ctx: AuthContext) {
    return this.timetable.getIcsLink(query, ctx);
  }

  /** GET /timetable/calendar.ics?token=... —— 外部日历客户端订阅入口（HMAC 只读验签） */
  @Public()
  @Get('calendar.ics')
  async calendarIcs(@Query('token') token: string | undefined, @Res() res: Response) {
    const { classCode, ics } = await this.timetable.renderIcsByToken(token);
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="classplus-${classCode}.ics"`);
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.send(ics);
  }

  /** GET /timetable/periods —— 节次时间表 */
  @Get('periods')
  periods(@Query(new ZodPipe(classQuerySchema)) query: ClassQuery, @Ctx() ctx: AuthContext) {
    return this.timetable.listPeriods(query, ctx);
  }

  /** PUT /timetable/periods —— 批量覆盖节次时间表（classCode 可放 body，也可放 query） */
  @Put('periods')
  @RequireRole('class_officer')
  putPeriods(
    @Body(new ZodPipe(putPeriodsSchema)) dto: PutPeriodsInput,
    @Query(new ZodPipe(classQuerySchema)) query: ClassQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.timetable.putPeriods({ ...dto, classCode: dto.classCode ?? query.classCode }, ctx);
  }

  /**
   * PUT /timetable/term —— **契约外新增**（主控要求）：设置学期起点，写 platform_app_meta。
   * 没有它就无法把「第几周」算出来，整周课表的单双周/周次过滤也无从生效。
   */
  @Put('term')
  @RequireRole('class_officer')
  putTerm(
    @Body(new ZodPipe(putTermSchema)) dto: PutTermInput,
    @Query(new ZodPipe(classQuerySchema)) query: ClassQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.timetable.putTerm({ ...dto, classCode: dto.classCode ?? query.classCode }, ctx);
  }

  /** POST /timetable/slots —— 加课（同班同星期同节次重叠 → 409 slot_overlap） */
  @Post('slots')
  @RequireRole('class_officer')
  createSlot(
    @Body(new ZodPipe(createSlotSchema)) dto: CreateSlotInput,
    @Query(new ZodPipe(classQuerySchema)) query: ClassQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.timetable.createSlot({ ...dto, classCode: dto.classCode ?? query.classCode }, ctx);
  }

  /** PATCH /timetable/slots/:id —— 改课 */
  @Patch('slots/:id')
  @RequireRole('class_officer')
  updateSlot(
    @Param('id') id: string,
    @Body(new ZodPipe(updateSlotSchema)) dto: UpdateSlotInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.timetable.updateSlot(id, dto, ctx);
  }

  /** DELETE /timetable/slots/:id —— 删课（级联删掉该课的调课记录） */
  @Delete('slots/:id')
  @RequireRole('class_officer')
  deleteSlot(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.timetable.deleteSlot(id, ctx);
  }

  /** POST /timetable/changes —— 停课 / 调课 / 补课（按日期） */
  @Post('changes')
  @RequireRole('class_officer')
  createChange(
    @Body(new ZodPipe(createChangeSchema)) dto: CreateChangeInput,
    @Query(new ZodPipe(classQuerySchema)) query: ClassQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.timetable.createChange({ ...dto, classCode: dto.classCode ?? query.classCode }, ctx);
  }

  /** DELETE /timetable/changes/:id —— 撤销调整 */
  @Delete('changes/:id')
  @RequireRole('class_officer')
  deleteChange(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.timetable.deleteChange(id, ctx);
  }
}
