/**
 * 报名平铺看板的纯逻辑层（`/signup` 学生主视图）。
 *
 * 页面要回答的唯一问题是「我现在能报什么」——所以列表不再是「先选活动」的产物：
 * 所有开放活动下的组别直接摊平，每行自带活动名。
 *
 * 判定（能不能点、点了会不会掉进候补、要不要藏起来）全部在这里算完，
 * 组件只负责渲染，避免「按钮文案」和「按钮状态」两处各写一遍然后漂移。
 */

import type { ActivityRow } from '@/features/checkin/types';
import { ACTIVE_STATUSES, MODE_META } from './meta';
import type { GroupRow, RegistrationStatus } from './types';

/** 摊平后的一行：组别 + 它所属的活动（活动名是这行的第二行信息） */
export interface BoardEntry {
  key: string;
  activity: ActivityRow;
  group: GroupRow;
  /**
   * 这场活动的组别上限与我已经占用的数量。
   *
   * 服务端在 `GET /activities/:id/groups` 里下发（`maxGroups` / `myActiveCount`）。
   * 不带上它，看板就只知道"这一组能不能报"，不知道"这场活动我已经报满了"——
   * 于是第 3 个组别照样显示可点，点下去才被 409 拒。
   */
  limits: { maxGroups: number; myActiveCount: number };
}

/**
 * 一行在界面上的形态。
 * - `open` / `waitlist`：可点（waitlist = 已满但点了会进候补）
 * - `mine`：我已经在流程里（报名成功后**原地**变成这个形态，不搬到别处）
 * - `full` / `closed`：默认折叠进「显示已满」
 * - `hidden`：仅班委代报（M5），学生视图完全不渲染
 */
export type RowKind =
  | 'open'
  | 'waitlist'
  | 'mine'
  /**
   * 互斥组：我已经报了同 `mutexKey` 的另一个组别。
   *
   * 旧报名站把这种行渲染成「已报「X」，互斥」且不可点；迁移后这条判定丢了，
   * 学生看到的是可点的「报名」，点下去才被服务端 409 拒绝。
   */
  | 'mutex'
  /** 活动级组别上限已到（每人最多报 N 个） */
  | 'limit'
  | 'full'
  | 'closed'
  | 'hidden';

export interface GroupAction {
  kind: RowKind;
  /** 按钮文案：点之前就把结果说清楚（剩几位 / 候补第几位 / 满了） */
  label: string;
  disabled: boolean;
  /** 已报名行的状态（给徽章用）；没报名为 null */
  mineStatus: RegistrationStatus | null;
}

const ACTIVE = new Set<string>(ACTIVE_STATUSES);

function endMs(activity: ActivityRow): number {
  const value = new Date(activity.endAt).getTime();
  return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

export function rowKey(activity: ActivityRow, group: GroupRow): string {
  return `${activity.id}:${group.id}`;
}

export function isActivityClosed(activity: ActivityRow, now = Date.now()): boolean {
  return endMs(activity) <= now;
}

/** 只是「排过队/已确认」的报名才算活跃；rejected / cancelled 视为没报 */
export function activeMine(group: GroupRow): GroupRow['mine'] {
  return group.mine && ACTIVE.has(group.mine.status) ? group.mine : null;
}

export function modeLabel(group: GroupRow): string {
  return MODE_META[group.mode]?.label ?? group.mode;
}

/** 名额一句话（数字都来自服务端，前端不做减法） */
export function capacityText(group: GroupRow): string {
  if (group.remaining > 0) return `剩 ${group.remaining} / ${group.capacity} 位`;
  return group.allowWaitlist
    ? `已满 ${group.confirmed} / ${group.capacity} · 候补 ${group.waitlist} 人`
    : `已满 ${group.confirmed} / ${group.capacity}`;
}

/**
 * 按钮的唯一判定点。
 * 顺序很重要：**已报名优先于一切**——活动结束了也要让人看见自己报上了。
 */
export function groupAction(
  entry: BoardEntry,
  options: { canManage: boolean; now?: number },
): GroupAction {
  const { group, activity } = entry;
  const now = options.now ?? Date.now();
  const mine = activeMine(group);

  if (mine) {
    return { kind: 'mine', label: '取消', disabled: false, mineStatus: mine.status };
  }
  // M5「仅后台代报」：学生侧一个灰按钮占位都不给，班委走「管理」段
  if (group.mode === 'M5') {
    return { kind: 'hidden', label: '仅班委代报', disabled: true, mineStatus: null };
  }
  if (isActivityClosed(activity, now)) {
    return { kind: 'closed', label: '已结束', disabled: true, mineStatus: null };
  }
  /*
    互斥先于名额判断：互斥是「你根本没资格报」，跟剩几个位置无关。
    文案照旧报名站的样子，把冲突的组名说出来 —— 只写「互斥」学生不知道该退哪个。
  */
  if (group.mutexBlockedBy) {
    return {
      kind: 'mutex',
      label: `已报「${group.mutexBlockedBy}」，互斥`,
      disabled: true,
      mineStatus: null,
    };
  }
  /*
    活动级组别上限：这场活动我已经占满 N 个组别。
    和互斥一样，是"根本没资格报"，因此排在名额判断之前。
  */
  const { maxGroups, myActiveCount } = entry.limits;
  if (maxGroups > 0 && myActiveCount >= maxGroups) {
    return {
      kind: 'limit',
      label: `已报满 ${maxGroups} 个组别`,
      disabled: true,
      mineStatus: null,
    };
  }

  /*
    capacity=0 不是「不限名额」：后端 policy 直接按 confirmed >= capacity 判定，
    0 个名额在 M1/M2 下就是满员（M3/M4 仍可提交待审核，见下）。
  */
  const full = group.remaining <= 0;

  if (full && group.mode === 'M2' && group.allowWaitlist) {
    return {
      kind: 'waitlist',
      label: `报名 · 候补 · 第 ${group.waitlist + 1} 位`,
      disabled: false,
      mineStatus: null,
    };
  }
  /*
    M3 / M4 满员**仍然可报**，这一点必须排在 `full` 判断之前。

    旧报名站的口径：M3 提交只落 pending、完全不看 capacity，
    满不满在**审核那一刻**才决定（那时才会转 confirmed 或进候补）；
    M4 更是明确允许超额。

    原来这里先判 `full` 就 disabled，于是「审核制」的组别一旦有人报满，
    后来的人连提交都点不了 —— 班委永远看不到待审队列，
    等于把审核制变成了先到先得。
  */
  if (group.mode === 'M3' || group.mode === 'M4') {
    return { kind: 'open', label: '报名 · 待审核', disabled: false, mineStatus: null };
  }
  if (full) {
    return { kind: 'full', label: '报名 · 已满', disabled: true, mineStatus: null };
  }
  return {
    kind: 'open',
    label: group.remaining > 0 ? `报名 · 剩 ${group.remaining} 位` : '报名',
    disabled: false,
    mineStatus: null,
  };
}

/** 越早关窗越靠前；同活动内按班委定的 sortOrder */
export function sortEntries(entries: readonly BoardEntry[]): BoardEntry[] {
  return [...entries].sort((a, b) => {
    const endDiff = endMs(a.activity) - endMs(b.activity);
    if (endDiff !== 0) return endDiff;
    if (a.group.sortOrder !== b.group.sortOrder) return a.group.sortOrder - b.group.sortOrder;
    return a.group.name.localeCompare(b.group.name, 'zh-Hans-CN');
  });
}

export interface BoardBuckets {
  /** 主列表：能点的 + 我已在流程里的（原位保留，报名成功后原地换形态） */
  main: BoardEntry[];
  /** 折在「显示已满」开关后面的：已满 / 已结束 */
  secondary: BoardEntry[];
  /** 现在真的能点的条数 */
  openCount: number;
}

export function splitBoard(
  entries: readonly BoardEntry[],
  options: { canManage: boolean; now?: number },
): BoardBuckets {
  const main: BoardEntry[] = [];
  const secondary: BoardEntry[] = [];
  let openCount = 0;

  for (const entry of entries) {
    const action = groupAction(entry, options);
    if (action.kind === 'hidden') continue;
    if (action.kind === 'full' || action.kind === 'closed') {
      secondary.push(entry);
      continue;
    }
    main.push(entry);
    if (action.kind === 'open' || action.kind === 'waitlist') openCount += 1;
  }

  return { main, secondary, openCount };
}
