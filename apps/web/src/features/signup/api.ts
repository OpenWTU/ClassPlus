/**
 * 报名域接口封装（路径相对 `/api`）。
 * 形状见 `./types.ts`，逐字段对齐 `signup.service.ts` 的真实返回。
 */

import { api } from '@/lib/api';
import type { ActivityListResponse } from '@/features/checkin/types';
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

/** 改组入参（后端 `updateGroupSchema`，全部可选，只传要动的字段） */
export type UpdateGroupBody = Partial<CreateGroupBody>;

export interface RegisterBody {
  /** 班委代报：填别人学号（需 class_officer） */
  sno?: string;
  phone?: string;
  remark?: string;
}

export const signupApi = {
  /**
   * GET /activities?status=open&signupable=true
   * 报名下拉只列「可报名」的活动：纯报名型或已建组别的，
   * 避免把纯签到课程（形势与政策、晚自习等）混进来。
   */
  listOpenActivities(classCode?: string) {
    return api.get<ActivityListResponse>('/activities', {
      query: { classCode, status: 'open', signupable: 'true', size: 100 },
    });
  },

  /**
   * GET /activities?signupable=true —— **管理视角**的活动列表。
   *
   * 和 `listOpenActivities` 的唯一差别是**不带 `status=open`**。
   *
   * 这个差别是必须的：报名活动建出来是 `draft`，草稿状态本来就不该出现在
   * 学生看板上；但管理页要是也按 `open` 过滤，班委刚建好的活动就人间蒸发，
   * 连「发布」按钮都摸不到 —— 草稿成了死胡同。
   */
  listManageableActivities(classCode?: string) {
    return api.get<ActivityListResponse>('/activities', {
      query: { classCode, signupable: 'true', size: 100 },
    });
  },

  /** GET /activities/:id/roster —— 录取/候补名单（登入且属本班即可看） */
  roster(activityId: string) {
    return api.get<RosterResponse>(`/activities/${activityId}/roster`);
  },

  /** GET /activities/:id/groups */
  groups(activityId: string) {
    return api.get<GroupsResponse>(`/activities/${activityId}/groups`);
  },

  /**
   * POST /activities/:id/groups —— 班委建组（class_officer）
   *
   * 建组是报名的**前置条件**：没有组别，学生无从报名。
   * 之前前端漏接了这条链路，空态写着"组别由班委创建"却没有创建入口。
   */
  createGroup(activityId: string, body: CreateGroupBody) {
    return api.post<GroupRow>(`/activities/${activityId}/groups`, body);
  },

  /**
   * PATCH /groups/:gid —— 班委改组（class_officer）
   *
   * 只传要改的字段；`capacity` 调小到低于已确认人数时后端会拒绝
   * （不能把人挤掉，得先自己取消报名）。
   */
  updateGroup(groupId: string, body: UpdateGroupBody) {
    return api.patch<GroupRow>(`/groups/${groupId}`, body);
  },

  /** DELETE /groups/:gid —— 班委删组（class_officer）；组里还有人时后端拒绝 */
  deleteGroup(groupId: string) {
    return api.del<{ ok: true }>(`/groups/${groupId}`);
  },

  /** POST /groups/:gid/register —— 名额算法全在后端（行锁 + 事务） */
  register(groupId: string, body: RegisterBody = {}) {
    return api.post<RegisterResult>(`/groups/${groupId}/register`, body);
  },

  /** DELETE /registrations/:id —— 取消；取消 confirmed 会触发一次候补转正 */
  cancel(registrationId: string) {
    return api.del<CancelResult>(`/registrations/${registrationId}`);
  },

  /** GET /groups/:gid/registrations —— 班委查看明细（含候补队列） */
  registrations(groupId: string) {
    return api.get<RegistrationsResponse>(`/groups/${groupId}/registrations`);
  },

  /** POST /registrations/:id/review */
  review(registrationId: string, action: 'approve' | 'reject') {
    return api.post<RegisterResult>(`/registrations/${registrationId}/review`, { action });
  },

  /** GET /signup/mine */
  mine(classCode?: string) {
    return api.get<MySignupsResponse>('/signup/mine', {
      query: { classCode, limit: 100 },
    });
  },
};
