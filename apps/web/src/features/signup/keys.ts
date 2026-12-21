/**
 * 报名域 query key 与统一缓存失效助手。
 */

import type { QueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query';

export const signupKeys = {
  /** 开放报名的活动列表（学生参与视图） */
  openActivities: (classCode: string | null) => ['activities', classCode, 'signup', 'open'] as const,
  /** 管理视角：含草稿/进行中/已暂停/已结束 */
  manageActivities: (classCode: string | null) => ['activities', classCode, 'signup', 'manage'] as const,
  /** 活动列表通用前缀 */
  activitiesPrefix: ['activities'] as const,
  /** 单个活动的组别列表 */
  groups: (activityId: string) => queryKeys.groups(activityId),
  /** 单个组别的报名明细 */
  registrations: (groupId: string) => queryKeys.registrations(groupId),
  /** 我的报名记录 */
  mine: (classCode: string | null) => ['signup', 'mine', classCode ?? 'all'] as const,
  minePrefix: ['signup', 'mine'] as const,
  /** 单个活动的录取/候补名单 */
  roster: (activityId: string) => ['signup', 'roster', activityId] as const,
  rosterPrefix: ['signup', 'roster'] as const,
  /** 单活动通用前缀 */
  activityPrefix: ['activity'] as const,
};

/** 活动或报名状态变更后的统一缓存刷新 */
export function invalidateSignupAll(queryClient: QueryClient, activityId?: string, groupId?: string) {
  void queryClient.invalidateQueries({ queryKey: signupKeys.activitiesPrefix });
  void queryClient.invalidateQueries({ queryKey: signupKeys.minePrefix });
  void queryClient.invalidateQueries({ queryKey: signupKeys.rosterPrefix });
  if (activityId) {
    void queryClient.invalidateQueries({ queryKey: ['activity', activityId] });
    void queryClient.invalidateQueries({ queryKey: signupKeys.groups(activityId) });
    void queryClient.invalidateQueries({ queryKey: signupKeys.roster(activityId) });
  } else {
    void queryClient.invalidateQueries({ queryKey: signupKeys.activityPrefix });
  }
  if (groupId) {
    void queryClient.invalidateQueries({ queryKey: signupKeys.registrations(groupId) });
  }
}
