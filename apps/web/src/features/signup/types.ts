/**
 * 报名域前端类型 —— 对齐 `apps/api/src/modules/signup/signup.service.ts` 的 `mapGroup` / `mapReg`
 * 与 `listGroups` / `mine` 的返回（含 `confirmed/waitlist/pending/remaining/over/mine`）。
 */

import type { SignupMode, RegistrationStatus } from './meta';

export type { SignupMode, RegistrationStatus };

/** 一条报名记录 */
export interface RegistrationRow {
  id: string;
  groupId: string;
  personSno: string;
  personName: string;
  phone: string | null;
  remark: string | null;
  extra: unknown;
  status: RegistrationStatus;
  /** 候补位次，只有 waitlist 有值 */
  waitSeq: number | null;
  checkedInAt: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** `GET /activities/:id/groups` 的组别（含名额统计与「我的报名」） */
export interface GroupRow {
  id: string;
  activityId: string;
  name: string;
  description: string | null;
  capacity: number;
  mode: SignupMode;
  perUserLimit: number;
  allowWaitlist: boolean;
  mutexKey: string;
  extraFields: unknown;
  sortOrder: number;
  confirmed: number;
  waitlist: number;
  pending: number;
  /** 剩余名额（服务端算好，前端不自己减法） */
  remaining: number;
  /** 超额数（M4 审核放行可能出现） */
  over: number;
  mine: RegistrationRow | null;
  /**
   * 同 `mutexKey` 的**其它**组别名。
   *
   * 旧报名站下发 `mutex_peers`，前端据此显示「与「A」「B」互斥」。
   * 迁移后只剩裸 `mutexKey`，界面把内部字段直接印给学生看了（`互斥键 time_slot_1`）。
   */
  mutexPeers: string[];
  /**
   * 我已经报了哪个互斥组（非 null 表示本组不能再报）。
   *
   * 旧报名站叫 `mutexMine`。没有它，前端只能等点了才被 409 拒 ——
   * 按钮看起来完全可点，这是"报名还是有问题"最直接的一条。
   */
  mutexBlockedBy: string | null;
}

export interface GroupsResponse {
  activityId: string;
  classCode: string;
  /** 活动级：每人最多报几个组别；0 = 不限 */
  maxGroups: number;
  /** 我在本活动已占用的组别数 */
  myActiveCount: number;
  items: GroupRow[];
}

/**
 * `GET /groups/:gid/registrations`
 * 组别摘要来自 `mapGroup` + 事务里数的 `confirmed/waitlist/over`（**没有** `mine/pending/remaining`）。
 */
export interface RegistrationsResponse {
  group: Omit<GroupRow, 'mine' | 'pending' | 'remaining'>;
  items: RegistrationRow[];
}

/** `POST /groups/:gid/register` 的返回 */
export interface RegisterResult extends RegistrationRow {
  /** true = 已有活跃报名，服务端原样返回（幂等） */
  idempotent: boolean;
  promoted: RegistrationRow | null;
}

/** `DELETE /registrations/:id` */
export interface CancelResult {
  id: string;
  status: 'cancelled';
  /** 取消 confirmed 时被自动转正的候补者 */
  promoted: RegistrationRow | null;
}

/** `GET /signup/mine` */
export interface MySignupItem extends RegistrationRow {
  group: { id: string; name: string; capacity: number; mode: SignupMode };
  activity: {
    id: string;
    code: string;
    title: string;
    classCode: string;
    status: string;
    startAt: string;
    endAt: string;
  };
}

export interface MySignupsResponse {
  items: MySignupItem[];
  total: number;
}


/**
 * `GET /activities/:id/roster` —— 录取 / 候补名单榜。
 *
 * 服务端只回姓名，不含学号与手机号（旧报名站同口径：
 * "只暴露姓名/组别/状态，不暴露学号和手机号"）。
 */
export interface RosterEntry {
  name: string;
  /** 只有 waitlist 有值 */
  waitSeq?: number | null;
}

export interface RosterGroup {
  id: string;
  name: string;
  capacity: number;
  mode: SignupMode;
  confirmed: RosterEntry[];
  waitlist: RosterEntry[];
}

export interface RosterResponse {
  activityId: string;
  classCode: string;
  title: string;
  total: number;
  items: RosterGroup[];
}
