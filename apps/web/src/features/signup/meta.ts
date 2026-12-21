/**
 * 报名域的文案、状态徽章与格式化口径。
 */

import type { BadgeTone } from '@/components/ui';
import type { ActivityStatus } from '@/features/checkin/types';

export { formatDateTime, formatDateTimeFull, formatRange, percent } from '@/features/checkin/meta';

export type SignupMode = 'M1' | 'M2' | 'M3' | 'M4' | 'M5';
export type RegistrationStatus = 'pending' | 'confirmed' | 'waitlist' | 'rejected' | 'cancelled';

/** 名额模式语义 —— 与后端 `signup.policy.ts` 逐条对应 */
export const MODE_META: Record<SignupMode, { label: string; short: string; desc: string }> = {
  M1: { label: '满即拒', short: '先到先得', desc: '有名额直接确认；名额满了不能报名' },
  M2: { label: '满转候补', short: '满员候补', desc: '有名额直接确认；满了自动进入候补队列' },
  M3: { label: '先审后定', short: '审核竞争', desc: '报名后待班委审核，审核通过时才竞争名额' },
  M4: { label: '审核放行', short: '审核不限', desc: '报名后待班委审核，通过即确认（可超额）' },
  M5: { label: '仅后台代报', short: '仅代报', desc: '不接受本人报名，只能由班委代报' },
};

export const REG_STATUS_META: Record<RegistrationStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: '待审核', tone: 'accent' },
  confirmed: { label: '已确认', tone: 'success' },
  waitlist: { label: '候补中', tone: 'warning' },
  rejected: { label: '已拒绝', tone: 'danger' },
  cancelled: { label: '已取消', tone: 'neutral' },
};

export const ACTIVITY_STATUS_META: Record<ActivityStatus, { label: string; tone: BadgeTone }> = {
  draft: { label: '草稿', tone: 'neutral' },
  open: { label: '报名中', tone: 'success' },
  paused: { label: '已暂停', tone: 'warning' },
  closed: { label: '已结束', tone: 'neutral' },
  cancelled: { label: '已取消', tone: 'danger' },
  archived: { label: '已删除', tone: 'neutral' },
};

/** 仍在流程中的状态（可取消）；后端 `ACTIVE` 的口径 */
export const ACTIVE_STATUSES: readonly RegistrationStatus[] = ['pending', 'confirmed', 'waitlist'];

/** 只有待审核的报名可以被「通过」 */
export const REVIEWABLE_APPROVE: readonly RegistrationStatus[] = ['pending'];

/** 只有待审核/候补中能被「拒绝」；已确认的报名走「移出/取消」释放名额并触发候补补位 */
export const REVIEWABLE_REJECT: readonly RegistrationStatus[] = ['pending', 'waitlist'];

/** 格式化「每人最多报 N 组」文案 */
export function maxGroupsText(maxGroups?: number): string {
  if (!maxGroups || maxGroups <= 0) return '不限组数';
  if (maxGroups === 1) return '每人限选 1 组';
  return `每人最多报 ${maxGroups} 组`;
}
