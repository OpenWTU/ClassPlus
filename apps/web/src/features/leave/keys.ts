/**
 * 请假域 query key。
 * 基座 `lib/query.ts` 已经预留 `queryKeys.leaves(classCode, status)`，
 * 这里只补一个前缀键，方便审批后一次刷掉全部筛选组合。
 */

import { queryKeys } from '@/lib/query';
import type { LeaveStatus } from './types';

export const leaveKeys = {
  list: (classCode: string | null, status?: LeaveStatus) => queryKeys.leaves(classCode, status),
  /** `['leaves']` 前缀：提交/审批/撤销后连带刷新所有状态组合 */
  prefix: ['leaves'] as const,
};
