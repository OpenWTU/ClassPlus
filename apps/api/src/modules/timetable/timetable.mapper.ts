import { BadRequestException } from '@nestjs/common';
import type { CourseSlot, PeriodTime, ScheduleChange } from '@classplus/db';
import { dbToDate } from './timetable.date';
import {
  normalizeParity,
  slotState,
  type ChangeKind,
  type ChangeRow,
  type DaySlotView,
  type PeriodRow,
  type SlotRow,
  type SlotState,
  type WeekParity,
} from './timetable.week';

/**
 * 对外序列化。
 *
 * 铁律：BigInt 主键不能进 JSON.stringify（会抛 TypeError），所有 id 在这里统一转 string；
 * `@db.Date` 的 `date` 统一转 `YYYY-MM-DD` 字符串（前端只做展示与比较，不需要时区）。
 */

export function parseSlotId(raw: string | undefined): bigint {
  const text = (raw ?? '').trim();
  if (!/^\d{1,19}$/.test(text)) {
    throw new BadRequestException({ code: 'bad_slot_id', message: '课程 ID 不合法' });
  }
  return BigInt(text);
}

export function parseChangeId(raw: string | undefined): bigint {
  const text = (raw ?? '').trim();
  if (!/^\d{1,19}$/.test(text)) {
    throw new BadRequestException({ code: 'bad_change_id', message: '调课 ID 不合法' });
  }
  return BigInt(text);
}

/** Json 列 → 纯对象（过滤掉数组/标量/null） */
export function jsonRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function serializeSlotRow(row: CourseSlot): SlotRow {
  return {
    id: String(row.id),
    name: row.name,
    teacher: row.teacher ?? null,
    location: row.location ?? null,
    fenceLat: row.fenceLat ?? null,
    fenceLng: row.fenceLng ?? null,
    fenceRadius: row.fenceRadius ?? null,
    weekday: row.weekday,
    startPeriod: row.startPeriod,
    endPeriod: row.endPeriod,
    weekParity: normalizeParity(row.weekParity),
    weekStart: row.weekStart,
    weekEnd: row.weekEnd,
    color: row.color ?? null,
    note: row.note ?? null,
  };
}

export function serializePeriodRow(row: PeriodTime): PeriodRow {
  return { period: row.period, startTime: row.startTime, endTime: row.endTime };
}

export function serializeChangeRow(row: ScheduleChange): ChangeRow {
  return {
    id: String(row.id),
    date: dbToDate(row.date),
    kind: row.kind as ChangeKind,
    slotId: row.slotId === null ? null : String(row.slotId),
    payload: jsonRecord(row.payload),
  };
}

export function periodMap(rows: PeriodRow[]): Map<number, PeriodRow> {
  return new Map(rows.map((r) => [r.period, r]));
}

/** 「第 1-2 节」/「第 3 节」 */
export function periodTextOf(startPeriod: number, endPeriod: number): string {
  return startPeriod === endPeriod ? `第 ${startPeriod} 节` : `第 ${startPeriod}-${endPeriod} 节`;
}

/** 「08:00-09:40」；首节 startTime 或末节 endTime 缺失时给 null（前端只显示节次） */
export function timeTextOf(
  map: Map<number, PeriodRow>,
  startPeriod: number,
  endPeriod: number,
): string | null {
  const start = map.get(startPeriod)?.startTime;
  const end = map.get(endPeriod)?.endTime;
  if (!start || !end) return null;
  return `${start}-${end}`;
}

export interface DaySlotDto {
  id: string;
  slotId: string | null;
  name: string;
  teacher: string | null;
  location: string | null;
  /** 教学楼签到点（课表设过才有） */
  fence: { lat: number; lng: number; radius: number } | null;
  startPeriod: number;
  endPeriod: number;
  weekParity: WeekParity;
  weekStart: number;
  weekEnd: number;
  color: string | null;
  note: string | null;
  cancelled: boolean;
  reason: string | null;
  change: DaySlotView['change'];
  movedFrom: DaySlotView['movedFrom'];
  changeId: string | null;
  periodText: string;
  timeText: string | null;
}

export function toDaySlotDto(view: DaySlotView, periods: Map<number, PeriodRow>): DaySlotDto {
  return {
    id: view.key.startsWith('slot:') ? (view.slotId ?? view.key) : view.key,
    slotId: view.slotId,
    name: view.name,
    teacher: view.teacher,
    location: view.location,
    fence: view.fence,
    startPeriod: view.startPeriod,
    endPeriod: view.endPeriod,
    weekParity: view.weekParity,
    weekStart: view.weekStart,
    weekEnd: view.weekEnd,
    color: view.color,
    note: view.note,
    cancelled: view.cancelled,
    reason: view.reason,
    change: view.change,
    movedFrom: view.movedFrom,
    changeId: view.changeId,
    periodText: periodTextOf(view.startPeriod, view.endPeriod),
    timeText: timeTextOf(periods, view.startPeriod, view.endPeriod),
  };
}

export interface TodayCourseDto extends DaySlotDto {
  state: SlotState;
}

/** 今日课程：state 由「当前分钟数 vs 该节次首节 startTime / 末节 endTime」得出 */
export function toTodayCourseDto(
  view: DaySlotView,
  periods: Map<number, PeriodRow>,
  nowMinutes: number,
): TodayCourseDto {
  const base = toDaySlotDto(view, periods);
  if (view.cancelled) {
    return { ...base, state: 'cancelled' };
  }
  return {
    ...base,
    state: slotState(
      periods.get(view.startPeriod)?.startTime ?? null,
      periods.get(view.endPeriod)?.endTime ?? null,
      nowMinutes,
    ),
  };
}
