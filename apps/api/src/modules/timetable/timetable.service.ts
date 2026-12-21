import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@classplus/db';
import type { CourseSlot } from '@classplus/db';
import type { AuthContext } from '@classplus/shared';
import { roleRank } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { buildTimetableIcs, signIcsToken, verifyIcsToken } from './ics.helpers';
import {
  addDays,
  dateToDb,
  isValidISODate,
  isoWeekday,
  shanghaiNow,
  shanghaiToday,
} from './timetable.date';
import {
  buildDaySlots,
  normalizeParity,
  slotsConflict,
  thisWeekRange,
  weekOfDate,
  weekRangeOf,
  weekdayLabel,
  type ChangeRow,
  type PeriodRow,
  type SlotRow,
  type WeekParity,
  fenceOf,
} from './timetable.week';
import {
  jsonRecord,
  parseChangeId,
  parseSlotId,
  periodMap,
  serializeChangeRow,
  serializePeriodRow,
  serializeSlotRow,
  toDaySlotDto,
  toTodayCourseDto,
} from './timetable.mapper';
import type {
  ClassQuery,
  CreateChangeInput,
  CreateSlotInput,
  PutPeriodsInput,
  PutTermInput,
  UpdateSlotInput,
  WeekQuery,
} from './timetable.dto';

/**
 * 课表域（契约 §9）。
 *
 * 三处口径要先看明白：
 * 1. **教学周**：没有学期表，学期起点落在 `platform_app_meta`，key=`timetable:term:<classCode>`，
 *    value=`{"startDate":"2026-09-01"}`；`week = floor((date - startDate)/7) + 1`，下限 1。
 *    未配置时 `week=null`、`range` 退化为本周一到周日、响应带 `termConfigured:false`。
 * 2. **单双周**：`weekParity` 与 `weekStart/weekEnd` 是**与**关系，判断集中在 `timetable.week.ts`。
 * 3. **调课覆盖**：先按周取模板课，再套 `changes`（cancel 占位 / swap 移入 / add 追加）。
 */
const TERM_KEY_PREFIX = 'timetable:term:';
/** 写审计（契约通用要求 3：targetType=timetable） */
const AUDIT_TARGET = 'timetable';

const asJson = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;

const optionalText = (value: string | null | undefined): string | null => {
  const text = (value ?? '').trim();
  return text ? text : null;
};

export interface WeekDayDto {
  weekday: number;
  date: string;
  slots: ReturnType<typeof toDaySlotDto>[];
}

@Injectable()
export class TimetableService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------- 权限

  /** 当前用户在某班级工作区的对外角色（不在该工作区返回 null） */
  roleIn(ctx: AuthContext, classCode: string): string | null {
    const ws = ctx.workspaces.find((w) => w.slug === classCode || w.code === classCode);
    return ws ? ws.role : null;
  }

  canOfficer(classCode: string, ctx: AuthContext): boolean {
    if (ctx.platform) return true;
    const role = this.roleIn(ctx, classCode);
    return !!role && roleRank(role) >= roleRank('class_officer');
  }

  /** 写操作：班委及以上。守卫只能判「任意工作区角色」，班级范围在这里二次校验 */
  assertOfficer(classCode: string, ctx: AuthContext): void {
    if (this.canOfficer(classCode, ctx)) return;
    throw new ForbiddenException({
      code: 'insufficient_role',
      message: '需要该班级的班委及以上权限',
    });
  }

  /** 读操作：必须是该班工作区成员（或平台管理员） */
  assertMember(classCode: string, ctx: AuthContext): void {
    if (ctx.platform) return;
    if (this.roleIn(ctx, classCode)) return;
    throw new ForbiddenException({ code: 'forbidden_class', message: '你不在该班级工作区，无权查看课表' });
  }

  /**
   * 读接口的班级兜底：契约里 `/timetable/today`、`/timetable/periods` 没写 classCode，
   * 缺省取 JWT 里排序后的第一个班级工作区；连工作区都没有（纯平台账号）才报 400。
   */
  private resolveClassCode(classCode: string | undefined, ctx: AuthContext): string {
    if (classCode) return classCode;
    const first = ctx.workspaces[0]?.slug;
    if (first) return first;
    throw new BadRequestException({
      code: 'class_required',
      message: '需要 classCode：当前账号没有班级工作区',
    });
  }

  private async assertClassExists(classCode: string): Promise<void> {
    const unit = await this.prisma.orgUnit.findFirst({
      where: { code: classCode, type: 'class' },
      select: { id: true },
    });
    if (!unit) throw new BadRequestException({ code: 'class_not_found', message: '班级不存在' });
  }

  // ---------------------------------------------------------------- 学期起点（AppMeta）

  private termKey(classCode: string): string {
    return `${TERM_KEY_PREFIX}${classCode}`;
  }

  /** 学期起点；未配置/存的东西不合法一律当 null（宁可 week=null，也不要拿坏数据算周次） */
  async getTermStart(classCode: string): Promise<string | null> {
    const row = await this.prisma.appMeta.findUnique({
      where: { key: this.termKey(classCode) },
      select: { value: true },
    });
    if (!row) return null;
    const raw = typeof row.value === 'string' ? row.value : jsonRecord(row.value)?.startDate;
    return typeof raw === 'string' && isValidISODate(raw) ? raw.trim() : null;
  }

  /**
   * `PUT /timetable/term` —— 契约里没有，按主控要求补的写入入口（class_officer）。
   * 只写系统元数据表，不动 `schema.prisma`：没有学期起点表，硬塞进 PeriodTime/slot 都不合适。
   */
  async putTerm(dto: PutTermInput, ctx: AuthContext) {
    const classCode = this.resolveClassCode(dto.classCode, ctx);
    this.assertOfficer(classCode, ctx);
    await this.assertClassExists(classCode);

    const value = asJson({ startDate: dto.startDate });
    await this.prisma.appMeta.upsert({
      where: { key: this.termKey(classCode) },
      create: { key: this.termKey(classCode), value },
      update: { value },
    });
    await this.audit('timetable.term_update', classCode, { startDate: dto.startDate }, ctx);

    return {
      classCode,
      startDate: dto.startDate,
      termConfigured: true,
    };
  }

  // ---------------------------------------------------------------- 取数

  private async loadSlots(classCode: string): Promise<SlotRow[]> {
    const rows = await this.prisma.courseSlot.findMany({
      where: { classCode },
      orderBy: [{ weekday: 'asc' }, { startPeriod: 'asc' }, { id: 'asc' }],
    });
    return rows.map(serializeSlotRow);
  }

  private async loadPeriods(classCode: string): Promise<PeriodRow[]> {
    const rows = await this.prisma.periodTime.findMany({
      where: { classCode },
      orderBy: { period: 'asc' },
    });
    return rows.map(serializePeriodRow);
  }

  /**
   * 取覆盖某 7 天窗口的调课：
   * - `date` 落在窗口内的（cancel / swap 原日期 / add）
   * - `payload.toDate` 落在窗口内的 swap（跨周调课要能出现在目标周）
   *
   * 日期都是 `YYYY-MM-DD`，jsonb 里字符串比较即时间序，所以路径过滤可以直接用 gte/lte。
   */
  private async loadChanges(
    classCode: string,
    range: { start: string; end: string },
  ): Promise<ChangeRow[]> {
    const rows = await this.prisma.scheduleChange.findMany({
      where: {
        classCode,
        OR: [
          { date: { gte: dateToDb(range.start), lte: dateToDb(range.end) } },
          {
            kind: 'swap',
            payload: { path: ['toDate'], gte: range.start, lte: range.end },
          },
        ],
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    return rows.map(serializeChangeRow);
  }

  // ---------------------------------------------------------------- 整周课表

  async week(query: WeekQuery, ctx: AuthContext) {
    const classCode = this.resolveClassCode(query.classCode, ctx);
    this.assertMember(classCode, ctx);

    const [termStart, periods, slots] = await Promise.all([
      this.getTermStart(classCode),
      this.loadPeriods(classCode),
      this.loadSlots(classCode),
    ]);

    const today = shanghaiToday();
    const currentWeek = termStart ? (weekOfDate(today, termStart) ?? 1) : null;
    const week = termStart ? (query.week ?? currentWeek ?? 1) : null;
    const range =
      termStart && week !== null ? weekRangeOf(termStart, week) : thisWeekRange(today);

    const changes = await this.loadChanges(classCode, range);
    const map = periodMap(periods);

    const days: WeekDayDto[] = [];
    for (let offset = 0; offset < 7; offset += 1) {
      const date = addDays(range.start, offset);
      const weekday = isoWeekday(date);
      // 窗口内每天的周次单独算：学期起点若不是周一，7 天仍落在同一教学周（公式保证），
      // 但重算一次比依赖假设更稳。
      const dayWeek = termStart ? weekOfDate(date, termStart) : null;
      days.push({
        weekday,
        date,
        slots: buildDaySlots({ date, weekday, week: dayWeek, slots, changes }).map((view) =>
          toDaySlotDto(view, map),
        ),
      });
    }

    return {
      classCode,
      week,
      termConfigured: !!termStart,
      termStart: termStart ?? null,
      range,
      periods,
      days,
      changes: changes.map((change) => ({
        id: change.id,
        date: change.date,
        kind: change.kind,
        slotId: change.slotId,
        payload: change.payload,
      })),
    };
  }

  // ---------------------------------------------------------------- 今日课程

  async today(query: ClassQuery, ctx: AuthContext) {
    const classCode = this.resolveClassCode(query.classCode, ctx);
    this.assertMember(classCode, ctx);

    const [termStart, periods, slots] = await Promise.all([
      this.getTermStart(classCode),
      this.loadPeriods(classCode),
      this.loadSlots(classCode),
    ]);

    const now = shanghaiNow();
    // 可以指定日期：班委常想「提前把明天的签到建好」
    const targetDate = query.date ?? now.date;
    const weekday = isoWeekday(targetDate);
    const week = termStart ? weekOfDate(targetDate, termStart) : null;
    const changes = await this.loadChanges(classCode, { start: targetDate, end: targetDate });
    const map = periodMap(periods);

    const views = buildDaySlots({
      date: targetDate,
      weekday,
      week,
      slots,
      changes,
    });
    /**
     * 指定的是未来某天（比如提前建明天的签到）时，「当前分钟」没有意义 ——
     * 传 -1 让所有课都落在 upcoming，而不是被算成 already ended。
     * 指定的若是过去某天，同理不能拿今天的分钟数比较，统一算作已结束；
     * 否则昨天的课会全部显示成 upcoming。
     */
    const minutes = targetDate === now.date ? now.minutes : targetDate > now.date ? -1 : 24 * 60;
    const courses = views.map((view) => toTodayCourseDto(view, map, minutes));

    // next = 最近一节「还没开始」的；节次时间没配（state=unknown）时退化为按 startPeriod 取第一节，
    // 免得前端在首次配置节次表之前永远拿不到 next。
    const next =
      courses.find((course) => course.state === 'upcoming') ??
      courses.find((course) => course.state === 'unknown') ??
      null;

    return {
      classCode,
      date: targetDate,
      weekday,
      week,
      termConfigured: !!termStart,
      courses,
      next,
    };
  }

  // ---------------------------------------------------------------- 节次时间表

  async listPeriods(query: ClassQuery, ctx: AuthContext) {
    const classCode = this.resolveClassCode(query.classCode, ctx);
    this.assertMember(classCode, ctx);
    return { classCode, periods: await this.loadPeriods(classCode) };
  }

  /** 批量覆盖：先删本班全部节次再整体写入，保证没有残留的旧节次 */
  async putPeriods(dto: PutPeriodsInput, ctx: AuthContext) {
    const classCode = this.resolveClassCode(dto.classCode, ctx);
    this.assertOfficer(classCode, ctx);
    await this.assertClassExists(classCode);

    const rows = [...dto.periods].sort((a, b) => a.period - b.period);
    await this.prisma.$transaction(async (tx) => {
      await tx.periodTime.deleteMany({ where: { classCode } });
      if (rows.length) {
        await tx.periodTime.createMany({
          data: rows.map((row) => ({
            classCode,
            period: row.period,
            startTime: row.startTime,
            endTime: row.endTime,
          })),
        });
      }
    });
    await this.audit('timetable.periods_put', classCode, { periods: rows }, ctx);

    return { classCode, periods: rows };
  }

  // ---------------------------------------------------------------- 课程 slot

  /** 冲突校验：同班 + 同 weekday + 节次区间重叠 + 周次与单双周有交集 → 409 slot_overlap */
  private async assertNoConflict(
    classCode: string,
    candidate: {
      weekday: number;
      startPeriod: number;
      endPeriod: number;
      weekStart: number;
      weekEnd: number;
      weekParity: WeekParity;
    },
    excludeId?: bigint,
  ): Promise<void> {
    const rows = await this.prisma.courseSlot.findMany({
      where: {
        classCode,
        weekday: candidate.weekday,
        ...(excludeId === undefined ? {} : { id: { not: excludeId } }),
      },
    });
    for (const row of rows) {
      const other = serializeSlotRow(row);
      if (!slotsConflict(candidate, other)) continue;
      throw new ConflictException({
        code: 'slot_overlap',
        message:
          `与「${other.name}」（${weekdayLabel(other.weekday)} 第 ${other.startPeriod}-${other.endPeriod} 节）` +
          '节次重叠',
        details: { conflictSlotId: other.id },
      });
    }
  }

  async createSlot(dto: CreateSlotInput, ctx: AuthContext) {
    const classCode = this.resolveClassCode(dto.classCode, ctx);
    this.assertOfficer(classCode, ctx);
    await this.assertClassExists(classCode);

    const candidate = {
      weekday: dto.weekday,
      startPeriod: dto.startPeriod,
      endPeriod: dto.endPeriod,
      weekStart: dto.weekStart,
      weekEnd: dto.weekEnd,
      weekParity: normalizeParity(dto.weekParity),
    };
    await this.assertNoConflict(classCode, candidate);

    const created = await this.prisma.courseSlot.create({
      data: {
        classCode,
        name: dto.name,
        teacher: optionalText(dto.teacher),
        location: optionalText(dto.location),
        fenceLat: dto.fenceLat ?? null,
        fenceLng: dto.fenceLng ?? null,
        fenceRadius: dto.fenceRadius ?? null,
        weekday: dto.weekday,
        startPeriod: dto.startPeriod,
        endPeriod: dto.endPeriod,
        weekParity: candidate.weekParity,
        weekStart: dto.weekStart,
        weekEnd: dto.weekEnd,
        color: optionalText(dto.color),
        note: optionalText(dto.note),
      },
    });
    await this.audit('timetable.slot_create', String(created.id), serializeSlotRow(created), ctx);
    return this.slotPayload(created);
  }

  private async findSlotOrThrow(rawId: string) {
    const id = parseSlotId(rawId);
    const slot = await this.prisma.courseSlot.findUnique({ where: { id } });
    if (!slot) throw new NotFoundException({ code: 'slot_not_found', message: '课程不存在' });
    return slot;
  }

  async updateSlot(rawId: string, dto: UpdateSlotInput, ctx: AuthContext) {
    const slot = await this.findSlotOrThrow(rawId);
    this.assertOfficer(slot.classCode, ctx);

    const current = serializeSlotRow(slot);
    const merged = {
      weekday: dto.weekday ?? current.weekday,
      startPeriod: dto.startPeriod ?? current.startPeriod,
      endPeriod: dto.endPeriod ?? current.endPeriod,
      weekStart: dto.weekStart ?? current.weekStart,
      weekEnd: dto.weekEnd ?? current.weekEnd,
      weekParity: dto.weekParity ? normalizeParity(dto.weekParity) : current.weekParity,
    };
    if (merged.endPeriod < merged.startPeriod) {
      throw new BadRequestException({ code: 'invalid_period_range', message: '结束节次不能早于开始节次' });
    }
    if (merged.weekEnd < merged.weekStart) {
      throw new BadRequestException({ code: 'invalid_week_range', message: '结束周不能早于开始周' });
    }
    await this.assertNoConflict(slot.classCode, merged, slot.id);

    const data: Prisma.CourseSlotUpdateInput = { ...merged };
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.teacher !== undefined) data.teacher = optionalText(dto.teacher);
    if (dto.location !== undefined) data.location = optionalText(dto.location);
    // 定位三件套：传了就更新，传 null 表示清空（三个一起清）
    if (dto.fenceLat !== undefined) data.fenceLat = dto.fenceLat ?? null;
    if (dto.fenceLng !== undefined) data.fenceLng = dto.fenceLng ?? null;
    if (dto.fenceRadius !== undefined) data.fenceRadius = dto.fenceRadius ?? null;
    if (dto.color !== undefined) data.color = optionalText(dto.color);
    if (dto.note !== undefined) data.note = optionalText(dto.note);
    // 显式传 null 表示清空（前端 types.ts 里这些字段就是 `string | null`）
    if (dto.teacher === null) data.teacher = null;
    if (dto.location === null) data.location = null;
    if (dto.color === null) data.color = null;
    if (dto.note === null) data.note = null;

    const updated = await this.prisma.courseSlot.update({ where: { id: slot.id }, data });
    await this.audit(
      'timetable.slot_update',
      String(updated.id),
      { before: current, after: serializeSlotRow(updated) },
      ctx,
    );
    return this.slotPayload(updated);
  }

  async deleteSlot(rawId: string, ctx: AuthContext) {
    const slot = await this.findSlotOrThrow(rawId);
    this.assertOfficer(slot.classCode, ctx);

    // ScheduleChange.slotId 是 onDelete: Cascade，调课记录随之清掉，避免悬挂引用
    await this.prisma.courseSlot.delete({ where: { id: slot.id } });
    await this.audit('timetable.slot_delete', String(slot.id), serializeSlotRow(slot), ctx);
    return { ok: true, id: String(slot.id) };
  }

  /** 单条 slot 的返回形状：与整周课表里的 slot item 同构（change 恒为 null） */
  private async slotPayload(slot: CourseSlot) {
    const periods = periodMap(await this.loadPeriods(slot.classCode));
    const row = serializeSlotRow(slot);
    return toDaySlotDto(
      {
        key: `slot:${row.id}`,
        slotId: row.id,
        name: row.name,
        teacher: row.teacher,
        location: row.location,
        fence: fenceOf(row),
        startPeriod: row.startPeriod,
        endPeriod: row.endPeriod,
        weekParity: row.weekParity,
        weekStart: row.weekStart,
        weekEnd: row.weekEnd,
        color: row.color,
        note: row.note,
        cancelled: false,
        reason: null,
        change: null,
        movedFrom: null,
        changeId: null,
      },
      periods,
    );
  }

  // ---------------------------------------------------------------- 调课 / 停课 / 补课

  async createChange(dto: CreateChangeInput, ctx: AuthContext) {
    const classCode = this.resolveClassCode(dto.classCode, ctx);
    this.assertOfficer(classCode, ctx);
    await this.assertClassExists(classCode);

    let slotId: bigint | null = null;
    if (dto.slotId) {
      const slot = await this.prisma.courseSlot.findUnique({
        where: { id: parseSlotId(dto.slotId) },
      });
      if (!slot || slot.classCode !== classCode) {
        throw new BadRequestException({ code: 'slot_not_found', message: '课程不存在或不属于该班级' });
      }
      // cancel/swap 的 date 必须是这门课**真正上课的那一天**，否则「原日期不出现」无处生效，
      // 数据会变成永远不会被读到的孤儿记录。
      const slotWeekday = slot.weekday;
      if (isoWeekday(dto.date) !== slotWeekday) {
        throw new BadRequestException({
          code: 'date_weekday_mismatch',
          message: `该课程排在${weekdayLabel(slotWeekday)}，与 ${dto.date}（${weekdayLabel(isoWeekday(dto.date))}）不匹配`,
        });
      }
      slotId = slot.id;
    }

    const payload = this.normalizeChangePayload(dto);
    const created = await this.prisma.scheduleChange.create({
      data: {
        classCode,
        slotId,
        date: dateToDb(dto.date),
        kind: dto.kind,
        payload: payload as Prisma.InputJsonValue,
        createdBy: ctx.user.sno,
      },
    });
    await this.audit('timetable.change_create', String(created.id), serializeChangeRow(created), ctx);

    const change = serializeChangeRow(created);
    return {
      id: change.id,
      date: change.date,
      kind: change.kind,
      slotId: change.slotId,
      payload: change.payload,
    };
  }

  /** 调课 payload 的二次校验 + 归一（zod 只保证「形状像」，语义在这里收口） */
  private normalizeChangePayload(dto: CreateChangeInput): Record<string, unknown> {
    const payload: Record<string, unknown> = { ...(dto.payload ?? {}) };

    if (dto.kind === 'swap') {
      const toDate = payload.toDate;
      if (typeof toDate !== 'string' || !isValidISODate(toDate)) {
        throw new BadRequestException({
          code: 'invalid_payload',
          message: 'swap 的 payload.toDate 不是合法日期（YYYY-MM-DD）',
        });
      }
      const toStart = Number(payload.toStartPeriod);
      const toEnd = Number(payload.toEndPeriod);
      if (!Number.isInteger(toStart) || !Number.isInteger(toEnd) || toStart < 1 || toEnd > 14 || toEnd < toStart) {
        throw new BadRequestException({
          code: 'invalid_payload',
          message: 'swap 的 payload.toStartPeriod/toEndPeriod 不合法（1..14 且 toEnd >= toStart）',
        });
      }
      payload.toDate = toDate.trim();
      payload.toStartPeriod = toStart;
      payload.toEndPeriod = toEnd;
    }

    if (dto.kind === 'add') {
      const start = Number(payload.startPeriod);
      const end = Number(payload.endPeriod);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end > 14 || end < start) {
        throw new BadRequestException({
          code: 'invalid_payload',
          message: 'add 的 payload.startPeriod/endPeriod 不合法（1..14 且 end >= start）',
        });
      }
      payload.startPeriod = start;
      payload.endPeriod = end;
    }

    if (dto.kind === 'cancel') {
      const reason = payload.reason;
      if (reason !== undefined && reason !== null && typeof reason !== 'string') {
        throw new BadRequestException({ code: 'invalid_payload', message: 'cancel 的 payload.reason 应为字符串' });
      }
    }

    return payload;
  }

  async deleteChange(rawId: string, ctx: AuthContext) {
    const id = parseChangeId(rawId);
    const change = await this.prisma.scheduleChange.findUnique({ where: { id } });
    if (!change) throw new NotFoundException({ code: 'change_not_found', message: '调课记录不存在' });
    this.assertOfficer(change.classCode, ctx);

    await this.prisma.scheduleChange.delete({ where: { id: change.id } });
    await this.audit('timetable.change_delete', String(change.id), serializeChangeRow(change), ctx);
    return { ok: true, id: String(change.id) };
  }

  // ---------------------------------------------------------------- 审计

  /** 审计失败不影响主流程（写课表成功却因为日志 500 说不过去） */
  private async audit(
    action: string,
    targetId: string,
    after: unknown,
    ctx: AuthContext,
  ): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          actorSno: ctx.user.sno,
          action,
          targetType: AUDIT_TARGET,
          targetId: targetId.slice(0, 64),
          after: asJson(after),
        },
      });
    } catch {
      // 忽略：审计是旁路
    }
  }
  // ---------------------------------------------------------------- 日历订阅 (.ics)

  private icsSecret(): string {
    return (
      process.env.ICS_TOKEN_SECRET?.trim() ||
      process.env.JWT_SECRET?.trim() ||
      'classplus-dev-ics-secret'
    );
  }

  /** GET /timetable/ics-link —— 生成当前班级的只读 .ics 订阅链接 */
  async getIcsLink(query: ClassQuery, ctx: AuthContext) {
    const classCode = this.resolveClassCode(query.classCode, ctx);
    this.assertMember(classCode, ctx);
    const token = signIcsToken(classCode, this.icsSecret());
    return {
      classCode,
      token,
      path: `/api/timetable/calendar.ics?token=${encodeURIComponent(token)}`,
    };
  }

  /** GET /timetable/calendar.ics?token=... —— 公开只读 RFC 5545 课表输出 */
  async renderIcsByToken(token: string | undefined): Promise<{ classCode: string; ics: string }> {
    const classCode = verifyIcsToken(token, this.icsSecret());
    if (!classCode) {
      throw new ForbiddenException({ code: 'invalid_ics_token', message: '日历订阅链接无效或已失效' });
    }

    const [unit, termStart, periods, slots, rawChanges] = await Promise.all([
      this.prisma.orgUnit.findFirst({
        where: { code: classCode, type: 'class' },
        select: { name: true },
      }),
      this.getTermStart(classCode),
      this.loadPeriods(classCode),
      this.loadSlots(classCode),
      this.prisma.scheduleChange.findMany({
        where: { classCode },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
      }),
    ]);

    const changes = rawChanges.map(serializeChangeRow);
    const ics = buildTimetableIcs({
      classCode,
      className: unit?.name ?? undefined,
      termStart,
      periods,
      slots,
      changes,
    });
    return { classCode, ics };
  }

}
