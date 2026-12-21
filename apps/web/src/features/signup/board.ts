/**
 * 活动报名纯逻辑层（与 UI 解耦，供学生视图、管理视图及单测共用）。
 */

import type { ActivityRow, ActivityStatus } from '@/features/checkin/types';
import { ACTIVE_STATUSES, MODE_META } from './meta';
import type { GroupRow, RegistrationStatus } from './types';

export type ManageStatusFilter = 'all' | 'open' | 'draft' | 'paused' | 'closed';

export type GroupActionKind =
  | 'open'
  | 'waitlist'
  | 'mine'
  | 'mutex'
  | 'limit'
  | 'full'
  | 'closed'
  | 'not_open'
  | 'admin_only';

export interface GroupAction {
  kind: GroupActionKind;
  label: string;
  disabled: boolean;
  mineStatus: RegistrationStatus | null;
}

const ACTIVE = new Set<string>(ACTIVE_STATUSES);

function endMs(activity: ActivityRow): number {
  const value = new Date(activity.endAt).getTime();
  return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

function startMs(activity: ActivityRow): number {
  const value = new Date(activity.startAt).getTime();
  return Number.isFinite(value) ? value : 0;
}

/** 活动是否已过截止时间 */
export function isActivityExpired(activity: ActivityRow, now = Date.now()): boolean {
  return endMs(activity) <= now;
}

/** 只有 pending / confirmed / waitlist 算有效报名；cancelled / rejected 视为未报名 */
export function activeMine(group: GroupRow): GroupRow['mine'] {
  return group.mine && ACTIVE.has(group.mine.status) ? group.mine : null;
}

export function modeLabel(group: GroupRow): string {
  return MODE_META[group.mode]?.label ?? group.mode;
}

/** 名额一句话 */
export function capacityText(group: GroupRow): string {
  if (group.remaining > 0) return `剩 ${group.remaining} / ${group.capacity} 位`;
  return group.allowWaitlist && (group.mode === 'M2' || group.mode === 'M3')
    ? `已满 ${group.confirmed} / ${group.capacity} · 候补 ${group.waitlist} 人`
    : `已满 ${group.confirmed} / ${group.capacity}`;
}

/**
 * 单个组别对当前用户的唯一操作判定点（学生视图与管理视图共用）。
 */
export function resolveGroupAction(
  group: GroupRow,
  activity: Pick<ActivityRow, 'status' | 'endAt'>,
  limits?: { maxGroups: number; myActiveCount: number },
  now = Date.now(),
): GroupAction {
  const mine = activeMine(group);
  if (mine) {
    return { kind: 'mine', label: '取消报名', disabled: false, mineStatus: mine.status };
  }
  if (group.mode === 'M5') {
    return { kind: 'admin_only', label: '仅班委代报', disabled: true, mineStatus: null };
  }
  if (activity.status !== 'open') {
    const label =
      activity.status === 'draft'
        ? '草稿未发布'
        : activity.status === 'paused'
          ? '报名已暂停'
          : '报名已结束';
    return { kind: 'not_open', label, disabled: true, mineStatus: null };
  }
  if (endMs(activity as ActivityRow) <= now) {
    return { kind: 'closed', label: '已截止', disabled: true, mineStatus: null };
  }
  if (group.mutexBlockedBy) {
    return {
      kind: 'mutex',
      label: `与「${group.mutexBlockedBy}」互斥`,
      disabled: true,
      mineStatus: null,
    };
  }
  if (limits && limits.maxGroups > 0 && limits.myActiveCount >= limits.maxGroups) {
    return {
      kind: 'limit',
      label: `已达上限（最多 ${limits.maxGroups} 组）`,
      disabled: true,
      mineStatus: null,
    };
  }
  if (group.mode === 'M3' || group.mode === 'M4') {
    return { kind: 'open', label: '提交报名（需审核）', disabled: false, mineStatus: null };
  }
  const full = group.remaining <= 0;
  if (full && group.mode === 'M2' && group.allowWaitlist) {
    return {
      kind: 'waitlist',
      label: `加入候补（第 ${group.waitlist + 1} 位）`,
      disabled: false,
      mineStatus: null,
    };
  }
  if (full) {
    return { kind: 'full', label: '名额已满', disabled: true, mineStatus: null };
  }
  return {
    kind: 'open',
    label: group.remaining > 0 ? `立即报名 · 剩 ${group.remaining} 位` : '立即报名',
    disabled: false,
    mineStatus: null,
  };
}

/** 学生视角活动排序：未截止按最早截止在前，已截止沉底 */
export function sortActivitiesForStudent(activities: readonly ActivityRow[], now = Date.now()): ActivityRow[] {
  return [...activities].sort((a, b) => {
    const aExp = isActivityExpired(a, now) ? 1 : 0;
    const bExp = isActivityExpired(b, now) ? 1 : 0;
    if (aExp !== bExp) return aExp - bExp;
    const diff = endMs(a) - endMs(b);
    if (diff !== 0) return diff;
    return Number(b.id) - Number(a.id);
  });
}

const MANAGE_STATUS_ORDER: Record<ActivityStatus, number> = {
  open: 0,
  draft: 1,
  paused: 2,
  closed: 3,
  cancelled: 4,
  archived: 5,
};

/** 管理视角活动排序：进行中 → 草稿 → 已暂停 → 已结束，同状态最新在前 */
export function sortActivitiesForManage(activities: readonly ActivityRow[]): ActivityRow[] {
  return [...activities].sort((a, b) => {
    const ra = MANAGE_STATUS_ORDER[a.status] ?? 9;
    const rb = MANAGE_STATUS_ORDER[b.status] ?? 9;
    if (ra !== rb) return ra - rb;
    const diff = startMs(b) - startMs(a);
    if (diff !== 0) return diff;
    return Number(b.id) - Number(a.id);
  });
}

/** 按状态 Tab 与关键字筛选活动 */
export function filterActivities(
  activities: readonly ActivityRow[],
  statusFilter: ManageStatusFilter,
  keyword: string,
): ActivityRow[] {
  const q = keyword.trim().toLowerCase();
  return activities.filter((a) => {
    if (statusFilter === 'closed') {
      if (a.status !== 'closed' && a.status !== 'cancelled') return false;
    } else if (statusFilter !== 'all' && a.status !== statusFilter) {
      return false;
    }
    if (!q) return true;
    return (
      a.title.toLowerCase().includes(q) ||
      a.code.toLowerCase().includes(q) ||
      (a.description ?? '').toLowerCase().includes(q)
    );
  });
}

/** 判断活动是否为互斥投票类（所有非空组别共享同一个 mutexKey） */
export function isPollLikeGroups(groups: readonly GroupRow[]): boolean {
  if (groups.length < 2) return false;
  const firstKey = groups[0]?.mutexKey?.trim();
  if (!firstKey) return false;
  return groups.every((g) => g.mutexKey.trim() === firstKey);
}

/** 统计单活动组别汇总数据 */
export function summarizeGroups(groups: readonly GroupRow[]) {
  let capacity = 0;
  let confirmed = 0;
  let waitlist = 0;
  let pending = 0;
  let remaining = 0;
  for (const g of groups) {
    capacity += g.capacity;
    confirmed += g.confirmed;
    waitlist += g.waitlist;
    pending += g.pending;
    remaining += g.remaining;
  }
  return { capacity, confirmed, waitlist, pending, remaining, groupCount: groups.length };
}
