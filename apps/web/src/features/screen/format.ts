/**
 * 大屏专用的小格式化工具。
 *
 * 为什么不用 `features/checkin/meta.ts`：那边是「列表/表格」口径（`12-01 18:00`、`18:00`），
 * 投屏要的是秒级时钟（`19:23:07`）和大字日期（`2026年12月1日 周二`），
 * 混用会让两个页面互相牵制。纯函数，不引 React。
 */

import {
  formatClock,
  formatDateCn,
  formatHm,
  toDate,
  WEEKDAYS,
  type DateInput,
} from '@/lib/datetime';

/*
  时钟 / 中文日期 / 时分这三种格式的实现在 `@/lib/datetime`（全站唯一），
  这里再导出给大屏用；本文件只保留大屏独有的 `formatSeconds` / `formatSlot`。
*/
export { formatClock, formatDateCn, formatHm, toDate, WEEKDAYS, type DateInput };

/** 本文件剩余格式化用的补零 */
const pad = (n: number): string => String(n).padStart(2, '0');

/** `12/01 19:00 – 21:00`，跨天时两端都带日期 */
export function formatSlot(start: DateInput, end: DateInput): string {
  const a = toDate(start);
  const b = toDate(end);
  if (!a) return '时间待定';
  const head = `${pad(a.getMonth() + 1)}/${pad(a.getDate())} ${formatHm(a)}`;
  if (!b) return head;
  const sameDay =
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  return sameDay ? `${head} – ${formatHm(b)}` : `${head} – ${pad(b.getMonth() + 1)}/${pad(b.getDate())} ${formatHm(b)}`;
}

/** 倒计时够用就好：`28`、`9`（秒） */
export function formatSeconds(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return String(total);
}
