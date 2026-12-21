/**
 * 报名与活动生命周期接口封装（路径相对 `/api`）。
 * 所有活动增删改查、状态流转、复制、组别管理、报名/取消/审核统一收口于此。
 */

import { api } from '@/lib/api';
import type { ActivityListResponse, ActivityRow, ActivityStatus } from '@/features/checkin/types';
import type {
  CancelResult,
  GroupRow,
  GroupsResponse,
  MySignupsResponse,
  RegisterResult,
  RegistrationsResponse,
  RosterResponse,
} from './types';
import type { SignupMode } from './meta';

/** 建组入参（后端 `createGroupSchema`） */
export interface CreateGroupBody {
  name: string;
  description?: string;
  capacity: number;
  mode?: SignupMode;
  perUserLimit?: number;
  allowWaitlist?: boolean;
  mutexKey?: string;
  sortOrder?: number;
}

/** 改组入参（后端 `updateGroupSchema`） */
export type UpdateGroupBody = Partial<CreateGroupBody>;

/** 一步创建报名活动入参（含可选初始组别 + 立即发布开关） */
export interface CreateSignupActivityBody {
  classCode: string;
  title: string;
  description?: string;
  startAt: string;
  endAt: string;
  signupMaxGroups?: number;
  publishNow?: boolean;
  groups?: CreateGroupBody[];
}

/** 编辑报名活动入参 */
export interface UpdateSignupActivityBody {
  title?: string;
  description?: string;
  startAt?: string;
  endAt?: string;
  signupMaxGroups?: number;
}

export interface RegisterBody {
  /** 班委代报：填别人学号（需 class_officer） */
  sno?: string;
  phone?: string;
  remark?: string;
}

const pathId = (value: string) => encodeURIComponent(value);

export const signupApi = {
  // ---------------------------------------------------------------- 活动 CRUD

  /** GET /activities?status=open&signupable=true —— 学生视角开放活动 */
  listOpenActivities(classCode?: string) {
    return api.get<ActivityListResponse>('/activities', {
      query: { classCode, status: 'open', signupable: 'true', size: 100 },
    });
  },

  /** GET /activities?signupable=true —— 管理视角全部报名活动（不含已归档/删除） */
  listManageableActivities(classCode?: string) {
    return api.get<ActivityListResponse>('/activities', {
      query: { classCode, signupable: 'true', size: 100 },
    });
  },

  /** POST /activities —— 一步创建纯报名活动（支持同时建组与立即发布） */
  createActivity(body: CreateSignupActivityBody) {
    return api.post<ActivityRow>('/activities', {
      ...body,
      type: 'event',
      checkinEnabled: false,
    });
  },

  /** PATCH /activities/:id —— 修改活动信息与限报组数 */
  updateActivity(activityId: string, body: UpdateSignupActivityBody) {
    return api.patch<ActivityRow>(`/activities/${pathId(activityId)}`, body);
  },

  /** PATCH /activities/:id/status —— 发布 / 暂停 / 结束 / 重开 */
  setActivityStatus(activityId: string, status: ActivityStatus) {
    return api.patch<ActivityRow>(`/activities/${pathId(activityId)}/status`, { status });
  },

  /** POST /activities/:id/duplicate —— 复制活动（默认同时复制组别配置） */
  duplicateActivity(activityId: string, copyGroups = true) {
    return api.post<{ id: string; title: string; status: string; copiedGroups?: number }>(
      `/activities/${pathId(activityId)}/duplicate`,
      { copyGroups },
    );
  },

  /** DELETE /activities/:id —— 删除活动（后端归档软删，列表立即移除） */
  deleteActivity(activityId: string) {
    return api.del<{ ok: true; id: string; status: string }>(`/activities/${pathId(activityId)}`);
  },

  // ---------------------------------------------------------------- 组别与名单

  /** GET /activities/:id/groups */
  groups(activityId: string) {
    return api.get<GroupsResponse>(`/activities/${pathId(activityId)}/groups`);
  },

  /** GET /activities/:id/roster —— 录取/候补名单（本班成员可见） */
  roster(activityId: string) {
    return api.get<RosterResponse>(`/activities/${pathId(activityId)}/roster`);
  },

  /** POST /activities/:id/groups —— 班委建组 */
  createGroup(activityId: string, body: CreateGroupBody) {
    return api.post<GroupRow>(`/activities/${pathId(activityId)}/groups`, body);
  },

  /** PATCH /groups/:gid —— 班委改组 */
  updateGroup(groupId: string, body: UpdateGroupBody) {
    return api.patch<GroupRow>(`/groups/${pathId(groupId)}`, body);
  },

  /** DELETE /groups/:gid —— 班委删组（无有效报名时可删） */
  deleteGroup(groupId: string) {
    return api.del<{ ok: true }>(`/groups/${pathId(groupId)}`);
  },

  // ---------------------------------------------------------------- 报名 / 取消 / 审核

  /** POST /groups/:gid/register —— 本人报名或班委代报 */
  register(groupId: string, body: RegisterBody = {}) {
    return api.post<RegisterResult>(`/groups/${pathId(groupId)}/register`, body);
  },

  /** DELETE /registrations/:id —— 取消本人报名或班委移出成员（自动候补转正） */
  cancel(registrationId: string) {
    return api.del<CancelResult>(`/registrations/${pathId(registrationId)}`);
  },

  /** GET /groups/:gid/registrations —— 班委查看报名明细 */
  registrations(groupId: string) {
    return api.get<RegistrationsResponse>(`/groups/${pathId(groupId)}/registrations`);
  },

  /** POST /registrations/:id/review —— 班委审核通过/拒绝 */
  review(registrationId: string, action: 'approve' | 'reject') {
    return api.post<RegisterResult>(`/registrations/${pathId(registrationId)}/review`, { action });
  },

  /** GET /signup/mine —— 我的报名记录 */
  mine(classCode?: string) {
    return api.get<MySignupsResponse>('/signup/mine', {
      query: { classCode, limit: 100 },
    });
  },
};
