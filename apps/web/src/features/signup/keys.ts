/**
 * 报名域 query key。
 * 组别/明细直接复用基座已有的 `queryKeys.groups` / `queryKeys.registrations`，
 * 只补「开放活动列表」和「我的报名」两个（前缀与基座键保持一致，便于前缀失效）。
 */

import { queryKeys } from '@/lib/query';

export const signupKeys = {
  /** 开放报名的活动下拉（与签到列表共用 ['activities', classCode, ...] 前缀） */
  openActivities: (classCode: string | null) => ['activities', classCode, 'open'] as const,
  groups: (activityId: string) => queryKeys.groups(activityId),
  registrations: (groupId: string) => queryKeys.registrations(groupId),
  mine: (classCode: string | null) => ['signup', 'mine', classCode ?? 'all'] as const,
  minePrefix: ['signup', 'mine'] as const,
  /** 管理视角：含草稿/已结束，与学生看板的开放列表分开缓存 */
  manageActivities: (classCode: string | null) => ['activities', classCode, 'manage'] as const,
  /** 名单榜：只在展开时才拉，所以单开一条 key */
  roster: (activityId: string) => ['signup', 'roster', activityId] as const,
  /** 报名/取消/审核都会改变录取与候补名单，统一按前缀失效 */
  rosterPrefix: ['signup', 'roster'] as const,
  /** `['activity']` 前缀：组别、活动详情一并刷新 */
  activityPrefix: ['activity'] as const,
};
