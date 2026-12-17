/**
 * 大屏域接口封装 —— 只有一个接口：`GET /activities/:id/live`。
 * 路径相对 `/api`（基座 `lib/api.ts` 约定），失败统一抛 `ApiError`。
 */

import { api } from '@/lib/api';
import type { LiveResponse } from './types';

export const screenApi = {
  /** 大屏取数：当前有效码 + 统计 + 最近 8 条（权限 class_officer） */
  live(activityId: string) {
    return api.get<LiveResponse>(`/activities/${activityId}/live`);
  },
};
