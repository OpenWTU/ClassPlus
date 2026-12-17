/**
 * 课表域接口封装。classCode 走 query（与既有模块一致）。
 *
 * 后端 `notice/todo/timetable` 三个模块目前在仓里还是占位（只有 module 文件），
 * 所以这里对返回形状做了**轻量归一化**：数组缺失补空、periods 兼容数组/包一层对象。
 */

import { api } from '@/lib/api';
import type {
  CreateChangePayload,
  CreateSlotPayload,
  PeriodTime,
  SavePeriodsPayload,
  ScheduleChange,
  TimetableDay,
  TimetableSlot,
  TimetableToday,
  TimetableWeek,
  TodayCourse,
  UpdateSlotPayload,
  SaveTermPayload,
  TermResult,
} from './types';

const num = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

/** YYYY-MM-DD → ISO 星期 1..7（不经过本地时区） */
function weekdayOfDate(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return null;
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  return day === 0 ? 7 : day;
}

function normalizeFence(raw: unknown): TimetableSlot['fence'] {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  const lat = num(f.lat, Number.NaN);
  const lng = num(f.lng, Number.NaN);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng, radius: num(f.radius, 150) };
}

function normalizeMovedFrom(raw: unknown): TimetableSlot['movedFrom'] {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  const date = str(m.date);
  if (!date) return null;
  return {
    date: date.length > 10 ? date.slice(0, 10) : date,
    startPeriod: num(m.startPeriod, 1),
    endPeriod: num(m.endPeriod, num(m.startPeriod, 1)),
  };
}

function normalizeChangeMark(raw: unknown): TimetableSlot['change'] {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const kind = str(c.kind);
  if (!kind) return null;
  return {
    kind,
    id: c.id === undefined || c.id === null ? undefined : String(c.id),
    changeId: c.changeId === undefined || c.changeId === null ? undefined : String(c.changeId),
    date: str(c.date) ?? undefined,
    slotId: c.slotId === undefined || c.slotId === null ? null : String(c.slotId),
    payload:
      c.payload && typeof c.payload === 'object'
        ? (c.payload as Record<string, unknown>)
        : null,
  };
}

/**
 * 归一化一节课。
 *
 * `GET /timetable` 的 days[].slots 是后端 DaySlotDto：**没有顶层 weekday**，
 * 星期由所在 day 提供；调课移入块要用 movedFrom.date 反推模板课的原星期。
 * 不传 fallbackWeekday 会把所有课都当成周一，编辑保存时整门课被搬到周一。
 */
function normalizeSlot(raw: Record<string, unknown>, fallbackWeekday?: number): TimetableSlot {
  const rawSlotId = raw.slotId;
  const slotId =
    rawSlotId === undefined ? undefined : rawSlotId === null ? null : String(rawSlotId);
  const blockId =
    raw.id !== undefined && raw.id !== null && String(raw.id) !== '' ? String(raw.id) : undefined;
  return {
    // id 保持模板课程身份（写接口用）；块级唯一键另存 blockId（今日高亮用），
    // 否则调课移入块的 change:N 会被当成课程 id 提交给写接口。
    id: slotId ?? blockId ?? '',
    blockId,
    slotId,
    name: str(raw.name) ?? '未命名课程',
    teacher: str(raw.teacher),
    location: str(raw.location),
    weekday: num(raw.weekday, fallbackWeekday ?? 1),
    startPeriod: num(raw.startPeriod, 1),
    endPeriod: num(raw.endPeriod, num(raw.startPeriod, 1)),
    weekParity: str(raw.weekParity) ?? 'all',
    weekStart: typeof raw.weekStart === 'number' ? raw.weekStart : undefined,
    weekEnd: typeof raw.weekEnd === 'number' ? raw.weekEnd : undefined,
    color: str(raw.color),
    note: str(raw.note),
    fence: normalizeFence(raw.fence),
    cancelled: raw.cancelled === true,
    reason: str(raw.reason),
    movedFrom: normalizeMovedFrom(raw.movedFrom),
    changeId: raw.changeId === undefined || raw.changeId === null ? null : String(raw.changeId),
    change: normalizeChangeMark(raw.change),
  };
}

function normalizePeriods(raw: unknown): PeriodTime[] {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as Record<string, unknown> | null)?.periods)
      ? ((raw as Record<string, unknown>).periods as unknown[])
      : [];
  const out: PeriodTime[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const period = num(obj.period, 0);
    if (period <= 0) continue;
    out.push({
      period,
      startTime: str(obj.startTime) ?? '',
      endTime: str(obj.endTime) ?? '',
    });
  }
  return out.sort((a, b) => a.period - b.period);
}

function normalizeChange(raw: Record<string, unknown>): ScheduleChange | null {
  const id = raw.id === undefined || raw.id === null ? '' : String(raw.id);
  if (!id) return null;
  const date = str(raw.date);
  const kind = str(raw.kind);
  if (!date || !kind) return null;
  return {
    id,
    date: date.length > 10 ? date.slice(0, 10) : date,
    kind,
    slotId: raw.slotId === undefined || raw.slotId === null ? null : String(raw.slotId),
    payload:
      raw.payload && typeof raw.payload === 'object'
        ? (raw.payload as Record<string, unknown>)
        : null,
  };
}

function normalizeChanges(raw: unknown): ScheduleChange[] {
  if (!Array.isArray(raw)) return [];
  const out: ScheduleChange[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const change = normalizeChange(item as Record<string, unknown>);
    if (change) out.push(change);
  }
  return out;
}

function normalizeDay(raw: Record<string, unknown>): TimetableDay {
  const weekday = num(raw.weekday, 1);
  const slots = Array.isArray(raw.slots)
    ? raw.slots
        .filter((slot): slot is Record<string, unknown> => Boolean(slot) && typeof slot === 'object')
        .map((slot) => {
          // 调课移入块显示在目标日，但模板课的原星期在 movedFrom.date 里
          const moved = normalizeMovedFrom(slot.movedFrom);
          const sourceWeekday = moved ? weekdayOfDate(moved.date) : null;
          return normalizeSlot(slot, sourceWeekday ?? weekday);
        })
    : [];
  const date = str(raw.date) ?? '';
  return {
    weekday,
    date: date.length > 10 ? date.slice(0, 10) : date,
    slots,
  };
}

function normalizeTodayCourse(raw: Record<string, unknown>, fallbackWeekday?: number): TodayCourse {
  // 调课移入今日的课：模板课的原星期在 movedFrom.date 里，不能用「今天」顶替
  const moved = normalizeMovedFrom(raw.movedFrom);
  const sourceWeekday = moved ? weekdayOfDate(moved.date) : null;
  const rawWeekday = typeof raw.weekday === 'number' ? raw.weekday : (sourceWeekday ?? fallbackWeekday);
  const slot = normalizeSlot(raw, rawWeekday);
  return {
    ...slot,
    periodText: str(raw.periodText) ?? `第 ${slot.startPeriod}-${slot.endPeriod} 节`,
    timeText: str(raw.timeText) ?? '',
    state: str(raw.state) ?? 'upcoming',
  };
}

export const timetableApi = {
  /** GET /timetable?classCode&week —— week 缺省 = 当前教学周 */
  async week(params: { classCode?: string; week?: number | null }): Promise<TimetableWeek> {
    const raw = await api.get<Record<string, unknown>>('/timetable', {
      query: { classCode: params.classCode, week: params.week ?? undefined },
    });
    const range = (raw.range ?? {}) as Record<string, unknown>;
    const days = Array.isArray(raw.days)
      ? raw.days.map((day) => normalizeDay(day as Record<string, unknown>))
      : [];
    return {
      classCode: str(raw.classCode) ?? params.classCode ?? '',
      // 未配置学期起点时后端明确返回 week=null；不能拿请求参数/1 顶替，
      // 否则界面会显示一个假的「第 1 周」，且左右翻周实际上永远停在本周。
      week: typeof raw.week === 'number' && Number.isFinite(raw.week) ? raw.week : null,
      termConfigured: Boolean(raw.termConfigured),
      termStart: str(raw.termStart),
      range: {
        start: str(range.start) ?? '',
        end: str(range.end) ?? '',
      },
      periods: normalizePeriods(raw.periods),
      days: days.sort((a, b) => a.weekday - b.weekday),
      changes: normalizeChanges(raw.changes),
    };
  },

  /** GET /timetable/today —— 今日课程 + 下一节 + 实时 state */
  async today(classCode?: string): Promise<TimetableToday> {
    const raw = await api.get<Record<string, unknown>>('/timetable/today', {
      query: { classCode },
    });
    const weekday = num(raw.weekday, 0);
    const courses = Array.isArray(raw.courses)
      ? raw.courses
          .filter((course): course is Record<string, unknown> => Boolean(course) && typeof course === 'object')
          .map((course) => normalizeTodayCourse(course, weekday))
      : [];
    const nextRaw = raw.next;
    return {
      date: str(raw.date) ?? '',
      weekday,
      week: typeof raw.week === 'number' ? raw.week : undefined,
      courses,
      next:
        nextRaw && typeof nextRaw === 'object'
          ? normalizeTodayCourse(nextRaw as Record<string, unknown>, weekday)
          : null,
    };
  },

  /** GET /timetable/periods（week 返回里已内嵌，这里留作兜底/独立刷新） */
  async periods(classCode?: string): Promise<PeriodTime[]> {
    const raw = await api.get<unknown>('/timetable/periods', { query: { classCode } });
    return normalizePeriods(raw);
  },

  /** POST /timetable/slots —— class_officer */
  async createSlot(payload: CreateSlotPayload, classCode?: string): Promise<TimetableSlot | null> {
    const raw = await api.post<Record<string, unknown>>('/timetable/slots', payload, {
      query: { classCode },
    });
    return raw && typeof raw === 'object' ? normalizeSlot(raw) : null;
  },

  /** PATCH /timetable/slots/:id */
  async updateSlot(
    id: string,
    payload: UpdateSlotPayload,
    classCode?: string,
  ): Promise<TimetableSlot | null> {
    const raw = await api.patch<Record<string, unknown>>(`/timetable/slots/${id}`, payload, {
      query: { classCode },
    });
    return raw && typeof raw === 'object' ? normalizeSlot(raw) : null;
  },

  /** DELETE /timetable/slots/:id */
  removeSlot(id: string, classCode?: string): Promise<unknown> {
    return api.del(`/timetable/slots/${id}`, { query: { classCode } });
  },

  /** PUT /timetable/periods —— 批量覆盖节次时间 */
  savePeriods(payload: SavePeriodsPayload, classCode?: string): Promise<unknown> {
    return api.put('/timetable/periods', payload, { query: { classCode } });
  },

  /**
   * PUT /timetable/term —— 学期起点（class_officer）。
   * 只写 `app_meta` 里的一条元数据，不动任何已排的课：改了起始日，
   * 「第几周」整体平移，单双周 / 周次过滤随之重算。
   */
  updateTerm(payload: SaveTermPayload, classCode?: string): Promise<TermResult> {
    return api.put<TermResult>('/timetable/term', payload, { query: { classCode } });
  },

  /** POST /timetable/changes —— 停课 / 调课 / 补课 */
  createChange(payload: CreateChangePayload, classCode?: string): Promise<unknown> {
    return api.post('/timetable/changes', payload, { query: { classCode } });
  },

  /** DELETE /timetable/changes/:id */
  removeChange(id: string, classCode?: string): Promise<unknown> {
    return api.del(`/timetable/changes/${id}`, { query: { classCode } });
  },
};
