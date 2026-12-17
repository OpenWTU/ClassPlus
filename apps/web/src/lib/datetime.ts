/**
 * 时间格式化的**唯一实现**（前端）。
 *
 * ## 为什么收拢到这里
 *
 * 原来 5 个 feature 各写一份 `formatDateTime`（checkin / notice / todo / score / screen），
 * 其中 4 份逐字相同、第 5 份（score）连非法输入的回退都不一样（返回原串 vs `—`）。
 * 这类"复制粘贴出来的格式化函数"最坏的地方不是重复，而是**口径悄悄分叉**：
 * 一处改成"跨天补日期"，另一处没改，同一个活动在列表和详情里长成两个样子。
 *
 * ## 口径
 *
 * | 函数 | 输出 | 用在哪 |
 * |---|---|---|
 * | `formatDateTime` | `12-01 18:00` | 列表卡片（紧凑） |
 * | `formatDateTimeFull` | `2026-12-01 18:00` | 详情页、表单回显 |
 * | `formatTimeOfDay` | `18:00` | 表格时间列 |
 * | `formatRange` | `12-01 18:00 – 20:00`（跨天补结束日期） | 活动时间段 |
 * | `formatClock` | `19:23:07` | 大屏时钟 |
 * | `formatDateCn` | `12月1日 周二` | 大屏日期 |
 * | `formatHm` | `19:00` | 大屏时间段 |
 *
 * 所有函数对 `null / 无效日期` 一律给**稳定的占位**（`—` 或 `--:--`），
 * 绝不返回 `Invalid Date`，也绝不把原始字符串透给用户。
 */

export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export type DateInput = string | number | Date | null | undefined;

const pad = (n: number): string => String(n).padStart(2, '0');

/** 宽容解析：字符串 / 时间戳 / Date 都收，非法值返回 null（不抛） */
export function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** `12-01 18:00` —— 列表卡片里的紧凑时间 */
export function formatDateTime(value: DateInput): string {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `2026-12-01 18:00` —— 详情页与表单回显 */
export function formatDateTimeFull(value: DateInput): string {
  const date = toDate(value);
  if (!date) return '—';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `18:00` —— 表格里的时间列（省掉日期） */
export function formatTimeOfDay(value: DateInput): string {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 活动时间区间。
 * 跨天时给结束时间补上日期，避免「12-01 22:00 – 23:00」这种看不出是次日的写法。
 */
export function formatRange(start: DateInput, end: DateInput): string {
  const a = toDate(start);
  const b = toDate(end);
  if (!a) return '—';
  if (!b) return formatDateTime(a);
  const head = `${pad(a.getMonth() + 1)}-${pad(a.getDate())} ${pad(a.getHours())}:${pad(a.getMinutes())}`;
  const sameDay =
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  const tail = sameDay
    ? `${pad(b.getHours())}:${pad(b.getMinutes())}`
    : `${pad(b.getMonth() + 1)}-${pad(b.getDate())} ${pad(b.getHours())}:${pad(b.getMinutes())}`;
  return `${head} – ${tail}`;
}

/** `19:23:07` —— 大屏时钟 / 最近签到时间 */
export function formatClock(value: DateInput): string {
  const date = toDate(value);
  if (!date) return '--:--:--';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** `12月1日 周二` —— 大屏日期 */
export function formatDateCn(value: DateInput): string {
  const date = toDate(value);
  if (!date) return '';
  return `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()]}`;
}

/** `19:00` —— 大屏上的活动时间段 */
export function formatHm(value: DateInput): string {
  const date = toDate(value);
  if (!date) return '--:--';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * `Date` → `<input type="datetime-local">` 的 value（`2026-12-01T18:00`）。
 *
 * 三个 feature（checkin / notice / todo）各抄过一份，逐字相同。
 * 注意用**本地时间**而不是 `toISOString()`：后者是 UTC，
 * 在东八区会整体偏 8 小时，用户改一个时间结果存成另一个时间。
 */
export function toDateTimeLocalValue(value: Date | string): string {
  const date = toDate(value);
  if (!date) return '';
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

/**
 * `datetime-local` 的 value → `Date`（本地时区语义，与上面配对）。
 *
 * 注意：**这不是** `fromDateTimeLocalValue`。同名函数在过去有两个不同语义：
 *   · checkin/todo 版返回 `Date | null`（表单内部用）
 *   · notice 版返回 `string | null`（ISO，直接进请求体）
 * 名字相同、类型不同，最容易在重构里被"合并"成一个 bug。
 * 所以这里按语义分开命名：本函数给 `Date`，需要 ISO 的地方自己 `.toISOString()`。
 */
export function parseDateTimeLocalInput(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * `datetime-local` → ISO 字符串。
 *
 * notice 与 todo 的请求体要的就是这个（`expiresAt` / `dueAt` 都是 string|null）。
 * 与 `parseDateTimeLocalInput` 的区别只在**返回类型**，所以两个都保留、
 * 名字区分清楚，不做"看起来一样就合并"。
 */
export function toIsoFromDateTimeLocal(value: string): string | null {
  const date = parseDateTimeLocalInput(value.trim());
  return date ? date.toISOString() : null;
}
