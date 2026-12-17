/**
 * 待办域展示口径 + 时间格式化。纯函数，不引 React。
 */

import type { BadgeTone } from '@/components/ui';
import type { TodoPriority, TodoRow, TodoStatus } from './types';

export const PRIORITY_META: Record<number, { label: string; tone: BadgeTone; rank: string }> = {
  1: { label: '低', tone: 'neutral', rank: '低优先级' },
  2: { label: '中', tone: 'brand', rank: '普通' },
  3: { label: '高', tone: 'danger', rank: '高优先级' },
};

export const PRIORITY_OPTIONS: { value: string; label: string }[] = [
  { value: '3', label: '高（红色标记）' },
  { value: '2', label: '中' },
  { value: '1', label: '低' },
];

export const TODO_STATUS_META: Record<string, { label: string; tone: BadgeTone }> = {
  open: { label: '进行中', tone: 'brand' },
  done: { label: '已完成', tone: 'success' },
  cancelled: { label: '已取消', tone: 'neutral' },
};

/** 状态筛选（`status` 缺省 = 全部） */
export const TODO_STATUS_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'open', label: '未完成' },
  { value: 'done', label: '已完成' },
] as const;

export type TodoStatusFilter = (typeof TODO_STATUS_FILTERS)[number]['value'];

export const TODO_SCOPE_TABS = [
  { value: 'my', label: '我的' },
  { value: 'class', label: '班级' },
] as const;

export function priorityMeta(priority: number | null | undefined): {
  label: string;
  tone: BadgeTone;
  rank: string;
} {
  return PRIORITY_META[priority ?? 2] ?? PRIORITY_META[2]!;
}

export function statusMeta(status: string | null | undefined): { label: string; tone: BadgeTone } {
  if (!status) return TODO_STATUS_META.open!;
  return TODO_STATUS_META[status] ?? { label: status, tone: 'neutral' };
}

/*
  时间解析与格式化收拢到 `@/lib/datetime`；
  `formatDue` / `formatWhen` 是本域自己的相对口径，留在下面。
*/
import { formatDateTime, toDate } from '@/lib/datetime';

export { formatDateTime };
export {
  toDateTimeLocalValue,
  toIsoFromDateTimeLocal as fromDateTimeLocalValue,
} from '@/lib/datetime';

/** 本文件相对时间（今天/明天）用的补零 */
const pad = (n: number): string => String(n).padStart(2, '0');

/** 截止时间的可读描述：今天/明天/昨天 + 时刻，超过一周给绝对日期 */
export function formatDue(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return '无截止时间';
  const now = new Date();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (dayDiff === 0) return `今天 ${time}`;
  if (dayDiff === 1) return `明天 ${time}`;
  if (dayDiff === -1) return `昨天 ${time}`;
  if (dayDiff > 1 && dayDiff <= 6) return `${dayDiff} 天后 ${time}`;
  if (dayDiff < -1 && dayDiff >= -6) return `${-dayDiff} 天前 ${time}`;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}

/** 剩余时间的人话（逾期时给「已逾期 X」） */
export function dueHint(overdue: boolean, dueAt: string | null | undefined): string | null {
  const date = toDate(dueAt);
  if (!date) return null;
  const diff = date.getTime() - Date.now();
  const abs = Math.abs(diff);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const amount =
    abs < hour
      ? `${Math.max(1, Math.floor(abs / minute))} 分钟`
      : abs < day
        ? `${Math.floor(abs / hour)} 小时`
        : `${Math.floor(abs / day)} 天`;
  return overdue ? `已逾期 ${amount}` : `还剩 ${amount}`;
}

/* -------------------------------------------------------------------------- */
/* 首屏分区：只要「已逾期 / 今天到期」，其余进折叠区                            */
/* -------------------------------------------------------------------------- */

export type TodoBucket = 'overdue' | 'today' | 'later' | 'undated';

export interface BucketedTodos {
  /** 已过截止且未完成 —— 最需要先看的一堆 */
  overdue: TodoRow[];
  /** 今天 23:59 前截止 */
  today: TodoRow[];
  /** 明天及以后 */
  later: TodoRow[];
  /** 没有截止时间 */
  undated: TodoRow[];
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** 单条待办的紧迫度分区（已完成/已取消不参与分区，由调用方先过滤） */
export function todoBucket(todo: TodoRow, now: Date = new Date()): TodoBucket {
  const due = toDate(todo.dueAt);
  if (!due) return 'undated';
  if (todo.overdue || due.getTime() < now.getTime()) return 'overdue';
  return isSameDay(due, now) ? 'today' : 'later';
}

/** 截止升序（越早越前）；同一时刻按创建时间升序稳定排序 */
function byDueAsc(a: TodoRow, b: TodoRow): number {
  const left = toDate(a.dueAt)?.getTime() ?? Number.POSITIVE_INFINITY;
  const right = toDate(b.dueAt)?.getTime() ?? Number.POSITIVE_INFINITY;
  if (left !== right) return left - right;
  return a.createdAt.localeCompare(b.createdAt);
}

/** 按紧迫度分区，丢弃已完成/已取消（已完成单独一次请求，不进首屏） */
export function bucketTodos(items: TodoRow[], now: Date = new Date()): BucketedTodos {
  const out: BucketedTodos = { overdue: [], today: [], later: [], undated: [] };
  for (const todo of items) {
    if (todo.status === 'done' || todo.status === 'cancelled') continue;
    out[todoBucket(todo, now)].push(todo);
  }
  out.overdue.sort(byDueAsc);
  out.today.sort(byDueAsc);
  out.later.sort(byDueAsc);
  // 没有截止时间的按创建时间倒序（新加的在前）
  out.undated.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return out;
}

export type { TodoPriority, TodoStatus };
