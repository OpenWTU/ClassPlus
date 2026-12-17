/**
 * 通知域的展示口径与时间格式化。
 * 只放纯函数与常量，不引 React。
 */

import type { BadgeTone } from '@/components/ui';
import type { NoticeCategory } from './types';

/* -------------------------------------------------------------------------- */
/* 分类                                                                        */
/* -------------------------------------------------------------------------- */

export const NOTICE_CATEGORY_META: Record<string, { label: string; tone: BadgeTone }> = {
  general: { label: '公告', tone: 'neutral' },
  urgent: { label: '紧急', tone: 'danger' },
  activity: { label: '活动', tone: 'accent' },
  score: { label: '积分', tone: 'brand' },
  file: { label: '文件', tone: 'outline' },
};

/** 分类筛选 tabs：全部 + 4 类（general 归在「全部」里，不单独占 tab） */
export const NOTICE_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'urgent', label: '紧急' },
  { value: 'activity', label: '活动' },
  { value: 'score', label: '积分' },
  { value: 'file', label: '文件' },
] as const;

/**
 * 「更多分类」面板里的分类 chip（含 general，否则纯公告类目在筛选里够不着）。
 * 首屏不再铺这一排 —— 分类信息由每张卡上的徽章表达，这里只是可选的钻取入口。
 */
export const NOTICE_CATEGORY_CHIPS = [
  { value: 'general', label: '公告' },
  { value: 'urgent', label: '紧急' },
  { value: 'activity', label: '活动' },
  { value: 'score', label: '积分' },
  { value: 'file', label: '文件' },
] as const;

export type NoticeFilter = (typeof NOTICE_FILTERS)[number]['value'];

export const NOTICE_CATEGORY_OPTIONS: { value: NoticeCategory; label: string }[] = [
  { value: 'general', label: '公告' },
  { value: 'urgent', label: '紧急（红色标记）' },
  { value: 'activity', label: '活动' },
  { value: 'score', label: '积分' },
  { value: 'file', label: '文件' },
];

export function categoryMeta(category: string | null | undefined): { label: string; tone: BadgeTone } {
  if (!category) return NOTICE_CATEGORY_META.general!;
  return NOTICE_CATEGORY_META[category] ?? { label: category, tone: 'neutral' };
}

/* -------------------------------------------------------------------------- */
/* 时间                                                                        */
/* -------------------------------------------------------------------------- */

/*
  时间格式化实现收拢到 `@/lib/datetime`（原来 5 个 feature 各一份）。
  `formatRelative` 仍留在本文件 —— "刚刚 / 3 分钟前 / 昨天"是通知域自己的口径。
*/
import { formatDateTime, formatDateTimeFull, toDate } from '@/lib/datetime';

export { formatDateTime, formatDateTimeFull };
export {
  toDateTimeLocalValue,
  toIsoFromDateTimeLocal as fromDateTimeLocalValue,
} from '@/lib/datetime';

/** `刚刚 / 3 分钟前 / 2 小时前 / 昨天 / 12-01` —— 列表卡片上的相对时间 */
export function formatRelative(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return '—';
  const diff = Date.now() - date.getTime();
  if (diff < 0) return formatDateTime(date); // 未来时间（定时发布）直接给绝对时间
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 2 * day) return '昨天';
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  return formatDateTime(date);
}

/** 是否已过期（`expiresAt` 早于现在） */
export function isExpired(value: string | null | undefined): boolean {
  const date = toDate(value);
  return date ? date.getTime() < Date.now() : false;
}
