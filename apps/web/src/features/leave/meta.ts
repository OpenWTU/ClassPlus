/**
 * 请假域的文案口径与状态机判定。
 *
 * 状态机（与后端 `leave.service.ts` 头部注释逐条对应）：
 *   pending ──班委 approve──> officer_approved ──班长 approve──> approved
 *   pending ──班长 approve──> approved            （班长一签到底）
 *   pending | officer_approved ──reject──> rejected  （驳回 officer_approved 需班长）
 *   pending | officer_approved ──cancel──> cancelled （本人，或班长代撤）
 *   approved / rejected 是终态。
 *
 * 时间格式化统一复用签到域实现（同一个人维护，避免两份实现漂移）。
 */

import type { BadgeTone } from '@/components/ui';
import type { LeaveRow, LeaveStatus } from './types';
import { LIVE_LEAVE_STATUSES } from '@classplus/shared';

export {
  formatDateTime,
  formatDateTimeFull,
  formatRange,
  formatTimeOfDay,
  toDateTimeLocalValue,
  fromDateTimeLocalValue,
} from '@/features/checkin/meta';

export const LEAVE_STATUS_META: Record<
  LeaveStatus,
  { label: string; tone: BadgeTone; hint: string }
> = {
  pending: { label: '待班委审批', tone: 'warning', hint: '等班委初审' },
  officer_approved: { label: '班委已批', tone: 'accent', hint: '等班长终审' },
  approved: { label: '已准假', tone: 'success', hint: '两签完成，不计缺勤' },
  rejected: { label: '已驳回', tone: 'danger', hint: '流程结束' },
  cancelled: { label: '已撤销', tone: 'neutral', hint: '申请人撤回' },
};

/** 还在流程中（可撤销）的状态 */
/**
 * "还在流程里"的请假态。取 shared 的唯一定义 ——
 * 之前后端含 approved、前端不含，导致已批假的「撤销」按钮永远不渲染。
 */
export const LIVE_STATUSES: readonly LeaveStatus[] = LIVE_LEAVE_STATUSES;

export function isLiveLeave(status: LeaveStatus): boolean {
  return LIVE_STATUSES.includes(status);
}

/* -------------------------------------------------------------------------- */
/* 状态页签（班委/班长视角）                                                    */
/* -------------------------------------------------------------------------- */

export const LEAVE_TABS = [
  { value: 'all', label: '全部', statuses: null },
  { value: 'pending', label: '待审批', statuses: ['pending', 'officer_approved'] },
  { value: 'approved', label: '已准假', statuses: ['approved'] },
  { value: 'rejected', label: '已驳回', statuses: ['rejected'] },
] as const;

export type LeaveTabValue = (typeof LEAVE_TABS)[number]['value'];

export function matchLeaveTab(row: LeaveRow, tab: LeaveTabValue): boolean {
  const item = LEAVE_TABS.find((entry) => entry.value === tab);
  if (!item || !item.statuses) return true;
  return (item.statuses as readonly LeaveStatus[]).includes(row.status);
}

/* -------------------------------------------------------------------------- */
/* 身份 → 可用动作                                                             */
/* -------------------------------------------------------------------------- */

export interface LeaveViewer {
  /** 当前登录人学号 */
  sno: string | null;
  /** 班委及以上（class_officer / class_admin / 平台） */
  isOfficer: boolean;
  /** 班长 / 平台：能终审、能代撤 */
  isLeader: boolean;
}

export function isOwnLeave(row: LeaveRow, viewer: LeaveViewer): boolean {
  return Boolean(viewer.sno) && row.personSno === viewer.sno;
}

/**
 * 能不能「通过」：
 *  - pending → 班委即可（班长的通过由后端一次走完两签）
 *  - officer_approved → 只有班长
 *  - 自己的单子 → **班长可以自批**，班委不行
 *  - 终态 → 不给按钮
 *
 * ## 为什么放开班长自批
 *
 * 终审只有班长能做。原来一律禁止自审，导致班长自己的请假**永远卡在
 * pending**（单班长的小班里没人能终审，等于死锁）。现在允许班长自批，
 * 后端会强制在备注前加「自批」，审批留痕里一眼能看出来。
 *
 * 班委仍然不能自审 —— 班委是初审位，自己批自己就失去了监督意义。
 */
export function canApproveLeave(row: LeaveRow, viewer: LeaveViewer): boolean {
  if (isOwnLeave(row, viewer)) {
    // 自批只对班长开放，且必须还没到终态
    return viewer.isLeader && (row.status === 'pending' || row.status === 'officer_approved');
  }
  if (row.status === 'pending') return viewer.isOfficer;
  if (row.status === 'officer_approved') return viewer.isLeader;
  return false;
}

/** 能不能「驳回」：与通过同权（驳回 officer_approved 只有班长能点） */
export function canRejectLeave(row: LeaveRow, viewer: LeaveViewer): boolean {
  if (isOwnLeave(row, viewer)) return false;
  if (row.status === 'pending') return viewer.isOfficer;
  if (row.status === 'officer_approved') return viewer.isLeader;
  return false;
}

/** 能不能「撤销」：本人随时可撤未了结的；班长可代撤 */
export function canCancelLeave(row: LeaveRow, viewer: LeaveViewer): boolean {
  /*
    已批准的假也能撤（"批错了想撤"）——原来 approved 是终态、界面不给任何入口，
    班委批错人只能去改库。

    与服务端同一条规则：
      · 班长：随时能撤任何人的已批假（撤的权限要高于批的权限）
      · 本人：只能撤还没开始的；已开始还撤等于用撤销洗缺勤
      · 班委：不出现入口（找班长）
    注意这一段必须在 isLiveLeave 之前 —— `LIVE_STATUSES` 不含 approved，
    放在后面就永远走不到。
  */
  if (row.status === 'approved') {
    if (viewer.isLeader) return true;
    if (!isOwnLeave(row, viewer)) return false;
    return new Date(row.startAt).getTime() > Date.now();
  }
  if (!isLiveLeave(row.status)) return false;
  return isOwnLeave(row, viewer) || viewer.isLeader;
}


/* -------------------------------------------------------------------------- */
/* 审批留痕                                                                    */
/* -------------------------------------------------------------------------- */

export interface LeaveTrailItem {
  role: string;
  who: string;
  verb: string;
  at: string | null;
  note: string | null;
}

/** 把 officer 组与 leader 组字段还原成「谁在什么时候通过了 / 驳回了」 */
export function leaveTrail(row: LeaveRow): LeaveTrailItem[] {
  const trail: LeaveTrailItem[] = [];
  const leaderBy = row.leaderBy ?? row.finalBy ?? null;
  // 显示姓名而不是学号；后端没给（老数据/字段缺失）才退回学号
  const leaderWho = row.leaderName ?? leaderBy;
  const officerWho = row.officerName ?? row.officerBy;
  const leaderAt = row.leaderAt ?? row.finalAt ?? null;
  const leaderNote = row.leaderNote ?? row.finalNote ?? null;

  if (row.officerBy) {
    const verb = row.status === 'rejected' && !leaderBy ? '驳回' : '通过';
    trail.push({
      role: '班委',
      who: officerWho ?? '',
      verb,
      at: row.officerAt,
      note: row.officerNote,
    });
  }
  if (leaderBy) {
    /*
      已批假被撤销时后端把撤销人写在 leaderBy/leaderAt（覆盖原终审留痕），
      状态是 cancelled。这里不能沿用「通过/驳回」文案，否则会把撤销显示成通过；
      本人撤销已批假时 leaderBy 还是申请人自己，所以角色也不能硬写成「班长」。
    */
    const cancelled = row.status === 'cancelled';
    trail.push({
      role: cancelled ? '撤销人' : '班长',
      who: leaderWho ?? '',
      verb: cancelled ? '撤销' : row.status === 'rejected' ? '驳回' : '通过',
      at: leaderAt,
      note: leaderNote,
    });
  }
  return trail;
}

/** 审批动作的中文口径（toast 与二次确认标题共用） */
export const LEAVE_ACTION_COPY: Record<
  LeaveActionKey,
  { title: string; done: string; confirm: string; danger: boolean }
> = {
  approve: { title: '通过这条请假？', done: '已通过', confirm: '确认通过', danger: false },
  reject: { title: '驳回这条请假？', done: '已驳回', confirm: '确认驳回', danger: true },
  cancel: { title: '撤销这条请假？', done: '已撤销', confirm: '确认撤销', danger: true },
};

export type LeaveActionKey = 'approve' | 'reject' | 'cancel';

/** 补请窗口：只允许 3 天内的开始时间（更早的请找班长线下补录） */
export const RETRO_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
