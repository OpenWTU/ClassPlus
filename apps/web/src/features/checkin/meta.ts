/**
 * 签到域的展示文案与时间/复制等小工具。
 * 只放纯函数与常量，不引 React，方便在任意组件里复用。
 */

import type { BadgeTone } from '@/components/ui';
import type {
  ActivityStatus,
  ActivityType,
  AttendanceRow,
  CheckinPhase,
  CheckinReviewStatus,
  CheckinStatus,
  ReviewDecision,
} from './types';

/**
 * 「未签退」的唯一判定口径：已签到（approved 的 present/late）且 checkedOutAt 为空。
 * 明确不把 placeholder / 待审 / 驳回 / 缺席 / 请假算进去。
 */
export function isAwaitingCheckout(row: AttendanceRow): boolean {
  return (
    !row.placeholder &&
    row.reviewStatus === 'approved' &&
    row.checkedOutAt === null &&
    (row.status === 'present' || row.status === 'late')
  );
}

/* -------------------------------------------------------------------------- */
/* 徽章口径（tone 全部走设计 token，暗色自动适配）                              */
/* -------------------------------------------------------------------------- */

export const ACTIVITY_TYPE_META: Record<string, { label: string; tone: BadgeTone }> = {
  course: { label: '课程', tone: 'brand' },
  selfstudy: { label: '自习', tone: 'accent' },
  event: { label: '活动', tone: 'neutral' },
};

export const ACTIVITY_STATUS_META: Record<
  ActivityStatus,
  { label: string; tone: BadgeTone }
> = {
  draft: { label: '草稿', tone: 'neutral' },
  // 「已发布」= 通道打开；此刻究竟能不能签，由相位徽章表达（避免出现
  // 「进行中」与「未开始」两个徽章并列、用户不知道信哪个）
  open: { label: '已发布', tone: 'success' },
  paused: { label: '已暂停', tone: 'warning' },
  closed: { label: '已结束', tone: 'neutral' },
  cancelled: { label: '已取消', tone: 'danger' },
  archived: { label: '已归档', tone: 'outline' },
};

export const CHECKIN_STATUS_META: Record<string, { label: string; tone: BadgeTone }> = {
  present: { label: '已签到', tone: 'success' },
  early: { label: '早退', tone: 'accent' },
  late: { label: '迟到', tone: 'warning' },
  absent: { label: '未签到', tone: 'neutral' },
  leave: { label: '请假', tone: 'outline' },
};

/** 相位文案（契约 §1）：`before / checkin / late / checkout / ended` */
export const PHASE_META: Record<CheckinPhase, { label: string; tone: BadgeTone; hint: string }> = {
  before: { label: '未开始', tone: 'neutral', hint: '签到窗口还没开放' },
  checkin: { label: '签到中', tone: 'success', hint: '窗口内签到，记为已签到' },
  late: { label: '迟到时段', tone: 'warning', hint: '现在签到会记为迟到' },
  checkout: { label: '签退中', tone: 'accent', hint: '只能签退，签到通道已关闭' },
  ended: { label: '已结束', tone: 'neutral', hint: '签到与签退通道均已关闭' },
};

/** 审批态文案（契约 §3）：`rejected` 与 `revoked` 语义必须区分 */
export const REVIEW_META: Record<
  CheckinReviewStatus,
  { label: string; tone: BadgeTone; approveLabel: string }
> = {
  pending: { label: '待审', tone: 'warning', approveLabel: '待审' },
  approved: { label: '已通过', tone: 'success', approveLabel: '已通过' },
  rejected: { label: '已驳回', tone: 'danger', approveLabel: '已驳回' },
  revoked: { label: '已作废', tone: 'neutral', approveLabel: '已作废' },
};

/** 审批动作成功后的 toast 文案 */
export const REVIEW_DONE_LABEL: Record<ReviewDecision, string> = {
  approve: '已通过',
  reject: '已驳回',
  revoke: '已作废',
  restore: '已恢复',
};

/** 需要写备注的审批动作（作废/驳回会在明细里长期可见，必须能说明理由） */
export const REVIEW_NOTE_REQUIRED: readonly ReviewDecision[] = ['reject', 'revoke'];

/** 学生/前端兜底用的相位推导：服务端 `phase` 缺失时才用（旧后端） */
export function derivePhase(
  activity: {
    startAt: string;
    endAt: string;
    policy?: { windowMin?: number; allowCheckout?: boolean } | null;
  },
  now: number = Date.now(),
): CheckinPhase {
  // 脏数据（NaN/负数/无穷）不能把一个窗口算成 Invalid Date；与服务端 safeWindowMin 同口径回退 15
  const rawWindow = activity.policy?.windowMin;
  const windowMin = typeof rawWindow === 'number' && Number.isFinite(rawWindow) && rawWindow >= 0 ? rawWindow : 15;
  const span = windowMin * 60_000;
  const start = new Date(activity.startAt).getTime();
  const end = new Date(activity.endAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'ended';

  /*
    纯客户端兜底（服务端没给 `activity.phase` 时才用）。
    **必须与 `checkin.phase.ts` 的 `resolvePhase` 逐条对齐** ——
    原来这里写的是 `now <= start + span → checkin`、`now <= end → late`，
    既没有 `min(startAt+W, endAt)` 的收敛，`late` 上界也错成了 `endAt`，
    和服务端差着一整个窗口宽度。两边各算一套就会出现「页面说能签、提交被拒」。
  */
  const lateFrom = start + span;
  const checkinEnd = Math.min(lateFrom, end);
  const lateUntil = end - span;
  const checkoutEnd = end + span;

  if (now < start - span) return 'before';
  if (now <= checkinEnd) return 'checkin';
  if (now <= lateUntil) return 'late';
  /* endAt−W 之后：开签退→只能签退；不开签退→仍能补签，直到 endAt+W */
  if (now <= checkoutEnd) return activity.policy?.allowCheckout ? 'checkout' : 'late';
  return 'ended';
}

/** 后端 `DEAD_STATUSES`：这两种状态不再接受任何签到动作 */
export const DEAD_STATUSES: readonly ActivityStatus[] = ['cancelled', 'archived'];

export const ACTIVITY_TYPE_OPTIONS: { value: ActivityType; label: string }[] = [
  { value: 'course', label: '课程' },
  { value: 'selfstudy', label: '自习' },
  { value: 'event', label: '活动' },
];

export const CHECKIN_STATUS_OPTIONS: { value: CheckinStatus; label: string }[] = [
  { value: 'present', label: '已签到' },
  { value: 'late', label: '迟到' },
  { value: 'early', label: '早退' },
  { value: 'leave', label: '请假' },
  { value: 'absent', label: '未签到' },
];

/** 活动列表筛选 tab → 接口的 `status` 参数 */
export const ACTIVITY_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'open', label: '进行中' },
  { value: 'closed', label: '已结束' },
  { value: 'draft', label: '草稿' },
] as const;

export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number]['value'];

/* -------------------------------------------------------------------------- */
/* 时间                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 时间格式化：**实现已收拢到 `@/lib/datetime`**（原来 5 个 feature 各一份）。
 * 这里只做再导出，调用方 `from './meta'` 不用改。
 */
import { toDate } from '@/lib/datetime';

export {
  formatDateTime,
  formatDateTimeFull,
  formatRange,
  formatTimeOfDay,
  parseDateTimeLocalInput as fromDateTimeLocalValue,
  toDateTimeLocalValue,
} from '@/lib/datetime';

export { toDate };

/** 本文件其余函数（表单本地时间、倒计时）内部用的补零 */
const pad = (n: number): string => String(n).padStart(2, '0');

/** `<input type="date">` 需要的 `YYYY-MM-DD`（本地时区，不受 UTC 偏移影响） */
export function toDateInputValue(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 日期筛选的「当天 00:00:00」。
 * 列表接口用 `startAt >= from` / `startAt <= to` 比较，所以 from 要取天首、to 取天尾。
 */
export function dayStartIso(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** 日期筛选的「当天 23:59:59.999」 */
export function dayEndIso(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const date = new Date(`${value}T23:59:59.999`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** 倒计时 `mm:ss`（超过 1 小时用 `h:mm:ss`） */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

/* -------------------------------------------------------------------------- */
/* 其它                                                                        */
/* -------------------------------------------------------------------------- */

/** 复制到剪贴板；非安全上下文（http 局域网）回退到 execCommand */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 落到下面的兜底 */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/** 安全取百分比（分母为 0 时返回 0） */
export function percent(value: number, max: number): number {
  if (max <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((value / max) * 100)));
}

/** 签到方式中文（与后端 `CHECKIN_METHOD_LABELS` 同一口径，多了 `location`） */
export const METHOD_LABELS: Record<string, string> = {
  qr: '扫码',
  passcode: '口令',
  location: '定位',
  reverse_qr: '学生码',
  manual: '班委代签',
  import: '导入',
};

/** 签到方式的可读描述（`['qr','passcode']` → `扫码 + 口令`） */
export function methodsLabel(methods: readonly string[] | undefined): string {
  const list = methods ?? [];
  const names = list.map((m) => METHOD_LABELS[m] ?? m);
  return names.length > 0 ? names.join(' + ') : '未设置';
}

/**
 * 表单里可以勾选的签到方式：`manual` 是班委代签，不是学生侧方式，因此不出现在这里。
 * `location` 勾上就必须带围栏（后端按 Haversine 判定，越界 403 `fence_outside`）。
 */
export const CHECKIN_METHOD_OPTIONS = [
  { value: 'qr', label: '二维码', hint: '投屏/扫码' },
  { value: 'passcode', label: '口令', hint: '口头公布' },
  { value: 'location', label: '定位', hint: '围栏内才行' },
] as const;

export type SelectableMethod = (typeof CHECKIN_METHOD_OPTIONS)[number]['value'];

/** 围栏半径的可填范围 —— 与 `checkinPolicySchema.fence.radius` 一致 */
export const FENCE_RADIUS_MIN = 20;
export const FENCE_RADIUS_MAX = 5000;

/** 口令长度范围 —— 契约 A4：4–16 位，留空表示不启用口令方式 */
export const PASSCODE_LENGTH_MIN = 4;
export const PASSCODE_LENGTH_MAX = 16;

/**
 * 风险类型中文。
 * 权威来源在后端 `checkin.risk.ts` 的 `RISK_KIND_LABELS`（`GET /risks` 会直接给中文）；
 * 明细行只回原始 `riskKinds: string[]` 时用这张表兜底，未知 kind 原样显示、不吞线索。
 */
export { RISK_KIND_LABELS } from '@classplus/shared';



export { riskKindLabel } from '@classplus/shared';

/** 定位方式的提示（精度是 68% 置信半径，室内会明显变差） */
export function accuracyHint(accuracy: number | null | undefined): string {
  if (accuracy == null || !Number.isFinite(accuracy)) return '未取到当前定位';
  if (accuracy <= 30) return `精度约 ±${Math.round(accuracy)} 米，可以收窄围栏`;
  if (accuracy <= 100) return `精度约 ±${Math.round(accuracy)} 米，建议围栏半径 ≥ 100 米`;
  return `精度约 ±${Math.round(accuracy)} 米（较差不适合定位签到），换到窗边或室外再取一次`;
}
