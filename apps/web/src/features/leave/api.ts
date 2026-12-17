/**
 * 请假域接口封装（路径相对 `/api`）。
 * 形状见 `./types.ts`，逐字段对齐 `apps/api/src/modules/score/leave.service.ts`。
 */

import { api } from '@/lib/api';
import type {
  CreateLeaveBody,
  CreateLeaveResponse,
  LeaveAction,
  LeaveListResponse,
  LeaveRow,
  LeaveStatus,
} from './types';

export interface ListLeavesQuery {
  classCode?: string;
  /** 可选；不传 = 全部状态 */
  status?: LeaveStatus;
  /** 班委/班长可按学号过滤某人（学生传了也无效，后端强制只看自己） */
  sno?: string;
  page?: number;
  size?: number;
}

export const leaveApi = {
  /**
   * GET /leaves
   * 学生调用 → `scope:'self'`；班委/班长 → `scope:'class'`（看全班）。
   */
  list(query: ListLeavesQuery = {}) {
    return api.get<LeaveListResponse>('/leaves', {
      query: {
        classCode: query.classCode,
        status: query.status,
        sno: query.sno,
        page: query.page ?? 1,
        size: query.size ?? 50,
      },
    });
  },

  /** POST /leaves?classCode= —— 只有本人能提交（后端从 token 取学号） */
  create(classCode: string | null | undefined, body: CreateLeaveBody) {
    return api.post<CreateLeaveResponse>('/leaves', body, { query: { classCode } });
  },

  /**
   * POST /leaves/:id/action
   * `approve | reject | cancel`；权限与状态判定全在后端（403/409 有明确 message）。
   */
  action(id: string, action: LeaveAction, note?: string) {
    const trimmed = note?.trim();
    return api.post<LeaveRow>(`/leaves/${id}/action`, {
      action,
      ...(trimmed ? { note: trimmed.slice(0, 255) } : {}),
    });
  },
};
