/**
 * 课表域的日期口径：**一律按 Asia/Shanghai 的日历日**计算。
 *
 * 为什么不用 UTC 截断：`new Date().toISOString().slice(0, 10)` 在东八区凌晨 0-8 点会退回前一天，
 * 早读/第一节课正好落在这个窗口里。也不依赖进程 `TZ`：上海自 1991 年起不再实行夏令时，
 * 固定 +08:00 偏移即可，比调 `Intl` 快且不吃 ICU 数据。
 *
 * `@db.Date` 字段（`timetable_change.date`）在 PostgreSQL 里没有时区，Prisma 取出来是
 * 「UTC 零点的 Date」，所以写库用 `Date.UTC(...)`、读库用 UTC getter，绝不用本地 getter。
 */

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 'YYYY-MM-DD' 且必须是真实存在的日期（挡掉 2026-02-30） */
export function isValidISODate(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const m = ISO_DATE_RE.exec(text.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/** 上海此刻的日历日 + 当日分钟数（0..1439） */
export function shanghaiNow(now: Date = new Date()): { date: string; minutes: number } {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  return {
    date: isoFromParts(year, month, day),
    minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

export function shanghaiToday(now: Date = new Date()): string {
  return shanghaiNow(now).date;
}

/** 'YYYY-MM-DD' → `@db.Date` 的存法（UTC 零点） */
export function dateToDb(iso: string): Date {
  const m = ISO_DATE_RE.exec(iso.trim());
  if (!m) throw new Error(`非法日期：${iso}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/** `@db.Date` 取出的 Date → 'YYYY-MM-DD'（必须 UTC getter） */
export function dbToDate(value: Date): string {
  return isoFromParts(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
}

export function addDays(iso: string, days: number): string {
  const base = dateToDb(iso);
  return dbToDate(new Date(base.getTime() + days * 24 * 60 * 60 * 1000));
}

/** to - from 的天数（同口径日历日） */
export function diffDays(from: string, to: string): number {
  return Math.round((dateToDb(to).getTime() - dateToDb(from).getTime()) / (24 * 60 * 60 * 1000));
}

/** ISO 星期：周一=1 … 周日=7 */
export function isoWeekday(iso: string): number {
  return ((dateToDb(iso).getUTCDay() + 6) % 7) + 1;
}

/** 'HH:MM' → 分钟数；空/非法返回 null */
export function parseClock(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = HHMM_RE.exec(text.trim());
  if (!m) return null;
  return Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
}

function isoFromParts(year: number, month: number, day: number): string {
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}
