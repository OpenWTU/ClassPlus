/**
 * 中文展示标签的**唯一来源**。
 *
 * ## 为什么搬到 shared
 *
 * 这些映射原来在 `apps/api` 与 `apps/web` 各写一份：
 * 后端 `activity.policy.ts` 一份、前端 `useCheckinFocus.ts` 一份，
 * 内容一致但没人保证以后还一致（`leave` 就是后加的一档 —— 前端加上了，
 * 后端某处没加，于是考勤行显示"未签到"）。
 *
 * 标签属于**契约的一部分**：客户端不自己拼中文，只用这里给的。
 * 后端在 DTO 里下发 `statusLabel` 这类字段时也取这一份。
 */

/** 签到状态（对应 Prisma `CheckinStatus`） */
export const CHECKIN_STATUS_LABELS: Record<string, string> = {
  present: '已签到',
  late: '迟到',
  early: '早退',
  absent: '未签到',
  leave: '请假',
};

/** 签到方式（对应 Prisma `CheckinMethod`） */
export const CHECKIN_METHOD_LABELS: Record<string, string> = {
  qr: '扫码',
  passcode: '口令',
  manual: '班委代签',
  import: '导入',
  location: '定位',
  reverse_qr: '学生码',
};

/** 签到/签退记录的方向 */
export const CHECKIN_DIRECTION_LABELS: Record<string, string> = {
  in: '签到',
  out: '签退',
};

/** 审批四态（契约 §3） */
export const REVIEW_STATUS_LABELS: Record<string, string> = {
  pending: '待审',
  approved: '已通过',
  rejected: '已驳回',
  revoked: '已作废',
};

/** 活动状态（对应 Prisma `ActivityStatus`） */
export const ACTIVITY_STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  open: '已发布',
  paused: '已暂停',
  closed: '已结束',
  cancelled: '已取消',
  archived: '已归档',
};

/** 请假单状态：与 `LEAVE_STATUSES` 一一对应 */
export const LEAVE_STATUS_LABELS: Record<string, string> = {
  pending: '待审批',
  officer_approved: '班委已批',
  approved: '已准假',
  rejected: '已驳回',
  cancelled: '已撤销',
};

/**
 * 请假单的"活"状态：还能继续走流程的那些。
 *
 * 之前后端 `LIVE` 含 `approved`、前端 `LIVE_STATUSES` 不含 —— 前端因此
 * 从不给已批假渲染"撤销"按钮，直到把判断顺序调整才暴露。
 * 现在只有一个定义，`approved` 是否可撤由**动作层**（`canCancelLeave`）决定，
 * 不再靠"活状态"这条隐规则承载。
 */
export const LIVE_LEAVE_STATUSES = ['pending', 'officer_approved'] as const;

/**
 * 风险线索类型 → 中文。
 * 键名以**库里的真实 kind** 为准（含历史遗留的 `too_fast`），
 * 未知 kind 由调用方原样回显，不要吞掉线索。
 */
export const RISK_KIND_LABELS: Record<string, string> = {
  shared_device: '手机共用',
  out_of_fence: '围栏外',
  impossible_speed: '位移异常',
  too_fast: '位移异常',
  low_gps_accuracy: '定位精度低',
  passcode_leak: '口令泄露',
};

/** kind → 中文；未知 kind 原样回显（绝不吞掉线索，也不露出 snake_case 给用户） */
export function riskKindLabel(kind: string): string {
  return RISK_KIND_LABELS[kind] ?? kind;
}
