/**
 * 课表域纯算法：教学周推算 / 单双周 / 调课覆盖 / 冲突判定。
 *
 * 这里不碰 Prisma、不碰 Nest，只吃「已序列化的行」吐「视图对象」，
 * 所以每条规则都能单测、也能被 today 与 week 两个入口共用一份。
 *
 * 计算顺序（契约 §9 的核心口径）：
 *   1. 按 weekday 取模板课
 *   2. 先按 week 过滤：weekStart ≤ week ≤ weekEnd **且** 单双周匹配（两者是与关系）
 *   3. 再套 `changes`：cancel 抽走 → swap 抽走原日期 / 目标日期加回 → add 追一节
 */

import { addDays, diffDays } from './timetable.date';

export type WeekParity = 'all' | 'odd' | 'even';
export type ChangeKind = 'cancel' | 'swap' | 'add';
/** 契约只定义了 done/ongoing/upcoming；unknown=节次时间未配置，cancelled=停课占位（两者都已写进汇报） */
export type SlotState = 'done' | 'ongoing' | 'upcoming' | 'unknown' | 'cancelled';

/** 模板课（`timetable_slot` 的序列化行） */
export interface SlotRow {
  id: string;
  name: string;
  teacher: string | null;
  location: string | null;
  /** 教学楼签到点（原始列）；课表设过才有 */
  fenceLat: number | null;
  fenceLng: number | null;
  fenceRadius: number | null;
  weekday: number;
  startPeriod: number;
  endPeriod: number;
  weekParity: WeekParity;
  weekStart: number;
  weekEnd: number;
  color: string | null;
  note: string | null;
}

/** 调课（`timetable_change` 的序列化行） */
export interface ChangeRow {
  id: string;
  date: string;
  kind: ChangeKind;
  slotId: string | null;
  payload: Record<string, unknown> | null;
}

export interface PeriodRow {
  period: number;
  startTime: string;
  endTime: string;
}

/** 某一天的某一节课（可能是模板课 / 停课占位 / 调课移入 / 补课） */
/** 课表里的教学楼定位 → 围栏；没设过就是 null */
export function fenceOf(slot: {
  fenceLat: number | null;
  fenceLng: number | null;
  fenceRadius: number | null;
}): { lat: number; lng: number; radius: number } | null {
  if (slot.fenceLat == null || slot.fenceLng == null) return null;
  return { lat: slot.fenceLat, lng: slot.fenceLng, radius: slot.fenceRadius ?? 150 };
}

export interface DaySlotView {
  key: string;
  slotId: string | null;
  name: string;
  teacher: string | null;
  location: string | null;
  /** 教学楼签到点；课表设过才有，新建签到活动时一键带出 */
  fence: { lat: number; lng: number; radius: number } | null;
  startPeriod: number;
  endPeriod: number;
  weekParity: WeekParity;
  /** 周次范围也一并返回：前端拿日视图里的课去编辑时要能回填，否则会被默认值 1-20 覆盖 */
  weekStart: number;
  weekEnd: number;
  color: string | null;
  note: string | null;
  cancelled: boolean;
  reason: string | null;
  /**
   * 这节由哪条调整生成：只有 `add` 补课会带上（kind='add'）。
   * **swap 移入不用 change 表达**，改用顶层 `movedFrom` —— 契约只要求「movedFrom 字段标明」，
   * 而前端 `meta.ts` 把 `slot.change.kind==='swap'` 一律当作「这一节被调走」渲染，
   * 若移入块也带 kind='swap'，目标格会出现「已调出 + 调课自」两块重叠。
   */
  change: { kind: 'add'; changeId: string } | null;
  /** swap 移入：原日期与原始节次 */
  movedFrom: { date: string; startPeriod: number; endPeriod: number } | null;
  /** 生成这块的调整记录 id（swap / add 都有） */
  changeId: string | null;
}

export const WEEKDAY_LABELS = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export function weekdayLabel(weekday: number): string {
  return WEEKDAY_LABELS[weekday] ?? `星期${weekday}`;
}

export function normalizeParity(raw: string | null | undefined): WeekParity {
  return raw === 'odd' || raw === 'even' ? raw : 'all';
}

// --------------------------------------------------------------- 教学周

/**
 * 教学周：`floor((date - startDate) / 7) + 1`，下限 1。
 * 没有学期起点（`termStart === null`）时返回 null —— 调用方据此给 `termConfigured:false`。
 */
export function weekOfDate(dateIso: string, termStart: string | null): number | null {
  if (!termStart) return null;
  return Math.max(1, Math.floor(diffDays(termStart, dateIso) / 7) + 1);
}

/** 第 week 周的 7 天窗口（以学期起点对齐，第 1 周从 startDate 起） */
export function weekRangeOf(termStart: string, week: number): { start: string; end: string } {
  const start = addDays(termStart, (Math.max(1, week) - 1) * 7);
  return { start, end: addDays(start, 6) };
}

/** 未配置学期起点时的兜底：本周一到周日 */
export function thisWeekRange(todayIso: string): { start: string; end: string } {
  const weekday = ((new Date(`${todayIso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
  const start = addDays(todayIso, 1 - weekday);
  return { start, end: addDays(start, 6) };
}

// --------------------------------------------------------------- 单双周 / 冲突

/** 单双周匹配；week 未知（未配置学期）时一律放行 */
export function parityMatches(parity: WeekParity, week: number | null): boolean {
  if (week === null) return true;
  if (parity === 'all') return true;
  return parity === 'odd' ? week % 2 === 1 : week % 2 === 0;
}

/** 模板课是否出现在第 week 周：周次范围与单双周是与关系 */
export function slotInWeek(slot: SlotRow, week: number | null): boolean {
  if (week === null) return true;
  if (week < slot.weekStart || week > slot.weekEnd) return false;
  return parityMatches(slot.weekParity, week);
}

/** 节次区间是否重叠（闭区间） */
export function periodsOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

export function weeksIntersect(
  a: { weekStart: number; weekEnd: number },
  b: { weekStart: number; weekEnd: number },
): boolean {
  return a.weekStart <= b.weekEnd && b.weekStart <= a.weekEnd;
}

/** 单双周是否有交集：all 与任何都相交，odd 与 even 永不相交 */
export function paritiesIntersect(a: WeekParity, b: WeekParity): boolean {
  if (a === 'all' || b === 'all') return true;
  return a === b;
}

/** 冲突判定：同班（调用方已保证）+ 同 weekday + 节次重叠 + 周次与单双周有交集 */
export function slotsConflict(
  a: { weekday: number; startPeriod: number; endPeriod: number; weekStart: number; weekEnd: number; weekParity: WeekParity },
  b: { weekday: number; startPeriod: number; endPeriod: number; weekStart: number; weekEnd: number; weekParity: WeekParity },
): boolean {
  if (a.weekday !== b.weekday) return false;
  if (!periodsOverlap(a.startPeriod, a.endPeriod, b.startPeriod, b.endPeriod)) return false;
  if (!weeksIntersect(a, b)) return false;
  return paritiesIntersect(a.weekParity, b.weekParity);
}

// --------------------------------------------------------------- 调课覆盖

export interface BuildDayInput {
  /** 正在算的日历日 'YYYY-MM-DD' */
  date: string;
  /** 该日的 ISO 星期 1..7（与 slot.weekday 同口径，不信 slot 里存的旧值） */
  weekday: number;
  /** 该日的教学周；null = 未配置学期 */
  week: number | null;
  /** 本班全部模板课（不预先过滤，swap 移入需要跨周次取值） */
  slots: SlotRow[];
  /** 覆盖本日窗口的调课（含 date=今日的，以及 payload.toDate=今日的 swap） */
  changes: ChangeRow[];
}

/**
 * 算出某一天要显示的课程列表。
 *
 * - `cancel`：该日该 slot 换成 `cancelled:true` 的占位（前端能显示「校运会停课」）
 * - `swap`：原日期不出现；目标日期按 `toStartPeriod..toEndPeriod` 出现，带 `movedFrom`
 * - `add`：按 `payload` 里的课程信息在该日追加一节
 */
export function buildDaySlots(input: BuildDayInput): DaySlotView[] {
  const { date, weekday, week, slots, changes } = input;
  const slotById = new Map(slots.map((s) => [s.id, s]));

  const cancelledSlotIds = new Set<string>();
  const swappedOutSlotIds = new Set<string>();
  const cancelReasons = new Map<string, string | null>();

  for (const change of changes) {
    if (change.date !== date) continue;
    if (change.kind === 'cancel' && change.slotId) {
      cancelledSlotIds.add(change.slotId);
      const reason = change.payload?.reason;
      cancelReasons.set(change.slotId, typeof reason === 'string' ? reason : null);
    } else if (change.kind === 'swap' && change.slotId) {
      swappedOutSlotIds.add(change.slotId);
    }
  }

  const result: DaySlotView[] = [];

  // 1) 模板课：weekday + 周次 + 单双周
  for (const slot of slots) {
    if (slot.weekday !== weekday) continue;
    if (!slotInWeek(slot, week)) continue;
    if (swappedOutSlotIds.has(slot.id)) continue;
    if (cancelledSlotIds.has(slot.id)) {
      result.push({
        key: `slot:${slot.id}`,
        slotId: slot.id,
        name: slot.name,
        teacher: slot.teacher,
        location: slot.location,
        fence: fenceOf(slot),
        startPeriod: slot.startPeriod,
        endPeriod: slot.endPeriod,
        weekParity: slot.weekParity,
        weekStart: slot.weekStart,
        weekEnd: slot.weekEnd,
        color: slot.color,
        note: slot.note,
        cancelled: true,
        reason: cancelReasons.get(slot.id) ?? null,
        change: null,
        movedFrom: null,
        changeId: null,
      });
      continue;
    }
    result.push({
      key: `slot:${slot.id}`,
      slotId: slot.id,
      name: slot.name,
      teacher: slot.teacher,
      location: slot.location,
      fence: fenceOf(slot),
      startPeriod: slot.startPeriod,
      endPeriod: slot.endPeriod,
      weekParity: slot.weekParity,
      weekStart: slot.weekStart,
      weekEnd: slot.weekEnd,
      color: slot.color,
      note: slot.note,
      cancelled: false,
      reason: null,
      change: null,
      movedFrom: null,
      changeId: null,
    });
  }

  // 2) 停课占位：模板课被 cancel，但该 slot 本身不属于本日（如整周停课改到学期内其它日）时也要给占位，
  //    否则前端只看 date+slotId 就找不到这条停课记录。
  for (const change of changes) {
    if (change.kind !== 'cancel' || change.date !== date || !change.slotId) continue;
    if (result.some((v) => v.slotId === change.slotId)) continue;
    const slot = slotById.get(change.slotId);
    if (!slot) continue;
    result.push({
      key: `slot:${slot.id}`,
      slotId: slot.id,
      name: slot.name,
      teacher: slot.teacher,
      location: slot.location,
      fence: fenceOf(slot),
      startPeriod: slot.startPeriod,
      endPeriod: slot.endPeriod,
      weekParity: slot.weekParity,
      weekStart: slot.weekStart,
      weekEnd: slot.weekEnd,
      color: slot.color,
      note: slot.note,
      cancelled: true,
      reason: cancelReasons.get(slot.id) ?? null,
      change: null,
      movedFrom: null,
      changeId: null,
    });
  }

  // 3) swap 移入：目标日期 / 目标节次出现，带 movedFrom
  for (const change of changes) {
    if (change.kind !== 'swap' || !change.slotId) continue;
    const toDate = typeof change.payload?.toDate === 'string' ? change.payload.toDate : null;
    if (toDate !== date) continue;
    const slot = slotById.get(change.slotId);
    if (!slot) continue;
    const toStart = numberOr(change.payload?.toStartPeriod, slot.startPeriod);
    const toEnd = numberOr(change.payload?.toEndPeriod, slot.endPeriod);
    result.push({
      key: `change:${change.id}`,
      slotId: slot.id,
      name: slot.name,
      teacher: slot.teacher,
      location: slot.location,
      fence: fenceOf(slot),
      startPeriod: toStart,
      endPeriod: Math.max(toStart, toEnd),
      weekParity: slot.weekParity,
      weekStart: slot.weekStart,
      weekEnd: slot.weekEnd,
      color: slot.color,
      note: slot.note,
      cancelled: false,
      reason: null,
      change: null,
      movedFrom: { date: change.date, startPeriod: slot.startPeriod, endPeriod: slot.endPeriod },
      changeId: change.id,
    });
  }

  // 4) add 补课
  for (const change of changes) {
    if (change.kind !== 'add' || change.date !== date) continue;
    const payload = change.payload ?? {};
    const name = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : '临时课程';
    const startPeriod = numberOr(payload.startPeriod, 1);
    result.push({
      key: `change:${change.id}`,
      slotId: null,
      name,
      teacher: stringOrNull(payload.teacher),
      location: stringOrNull(payload.location),
      // 临时补课可以带定位；没带就不做围栏
      fence:
        typeof payload.fenceLat === 'number' && typeof payload.fenceLng === 'number'
          ? { lat: payload.fenceLat, lng: payload.fenceLng, radius: numberOr(payload.fenceRadius, 150) }
          : null,
      startPeriod,
      endPeriod: Math.max(startPeriod, numberOr(payload.endPeriod, startPeriod)),
      weekParity: normalizeParity(stringOrNull(payload.weekParity)),
      weekStart: numberOr(payload.weekStart, 1),
      weekEnd: numberOr(payload.weekEnd, 20),
      color: stringOrNull(payload.color),
      note: stringOrNull(payload.note),
      cancelled: false,
      reason: null,
      change: { kind: 'add', changeId: change.id },
      movedFrom: null,
      changeId: change.id,
    });
  }

  return result.sort((a, b) => a.startPeriod - b.startPeriod || a.endPeriod - b.endPeriod);
}

// --------------------------------------------------------------- 今日状态

/** 用节次时间的「首节 startTime / 末节 endTime」判断状态；缺时间配置时返回 unknown */
export function slotState(
  startTime: string | null,
  endTime: string | null,
  nowMinutes: number,
): SlotState {
  if (startTime === null || endTime === null) return 'unknown';
  const start = clockMinutes(startTime);
  const end = clockMinutes(endTime);
  if (start === null || end === null) return 'unknown';
  if (nowMinutes >= end) return 'done';
  if (nowMinutes >= start) return 'ongoing';
  return 'upcoming';
}

function clockMinutes(text: string): number | null {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) return null;
  return Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
