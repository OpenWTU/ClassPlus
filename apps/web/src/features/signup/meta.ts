/**
 * 报名域的文案口径。
 *
 * 时间/百分比这类纯格式化函数直接复用签到域的 `features/checkin/meta.ts`
 * （同一个人维护的两个 feature，避免两份实现漂移）。
 */

import type { BadgeTone } from '@/components/ui';

export { formatDateTime, formatDateTimeFull, formatRange, percent } from '@/features/checkin/meta';

export type SignupMode = 'M1' | 'M2' | 'M3' | 'M4' | 'M5';
export type RegistrationStatus = 'pending' | 'confirmed' | 'waitlist' | 'rejected' | 'cancelled';

/**
 * 名额模式语义 —— 与后端 `signup.policy.ts` 的注释逐条对应，
 * 界面上写成「一句话说明」，避免用户靠猜。
 */
export const MODE_META: Record<SignupMode, { label: string; desc: string }> = {
  M1: { label: '满即拒', desc: '有名额直接确认；名额满了不能报名' },
  M2: { label: '满转候补', desc: '有名额直接确认；满了自动进入候补队列' },
  M3: { label: '先审后定', desc: '报名后待班委审核，审核通过时才竞争名额' },
  M4: { label: '审核放行', desc: '报名后待班委审核，通过即确认（可超额）' },
  M5: { label: '仅后台代报', desc: '不接受本人报名，只能由班委代报' },
};

export const REG_STATUS_META: Record<RegistrationStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: '待审核', tone: 'accent' },
  confirmed: { label: '已确认', tone: 'success' },
  waitlist: { label: '候补中', tone: 'warning' },
  rejected: { label: '已拒绝', tone: 'danger' },
  cancelled: { label: '已取消', tone: 'neutral' },
};

/** 仍在流程中的状态（可取消）；后端 `ACTIVE` 的口径 */
export const ACTIVE_STATUSES: readonly RegistrationStatus[] = ['pending', 'confirmed', 'waitlist'];

/** 只有待审核的报名可以被「通过」——后端 `review` 里对 approve 单独校验 */
export const REVIEWABLE_APPROVE: readonly RegistrationStatus[] = ['pending'];
/**
 * 只有待审核/候补中能被「拒绝」；已确认的报名要走「取消」以释放名额并触发候补补位
 * （docs/spec/signup.md §2.6，后端 signup.service.reject 同口径）。
 */
export const REVIEWABLE_REJECT: readonly RegistrationStatus[] = ['pending', 'waitlist'];
