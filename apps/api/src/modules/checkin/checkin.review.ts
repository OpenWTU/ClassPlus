/**
 * 签到记录的审批四态（补齐契约 §3）。
 *
 * pending / approved / rejected / revoked 的语义**必须区分**（旧站 checkins.py:1039-1041）：
 *   pending  = 高风险待审，尚未算数
 *   approved = 班委通过，计入到场
 *   rejected = 补签申请被驳回（人没来，但申请人主动申报过）
 *   revoked  = 这次打卡被作废（曾算数、后被推翻），人不算到场
 *
 * 这里只放纯函数：矩阵是验收标准，必须能脱离数据库单测。
 */

export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'revoked';

export type ReviewDecision = 'approve' | 'reject' | 'revoke' | 'restore';

export { REVIEW_STATUS_LABELS } from '@classplus/shared';

export const REVIEW_DECISION_LABELS: Record<ReviewDecision, string> = {
  approve: '通过',
  reject: '驳回',
  revoke: '作废',
  restore: '恢复',
};

/**
 * 契约 §3 的状态流转表：
 *
 *   | decision | 允许的当前态        | 结果     |
 *   |----------|--------------------|---------|
 *   | approve  | pending / rejected | approved |
 *   | reject   | pending            | rejected |
 *   | revoke   | approved / pending | revoked  |
 *   | restore  | rejected / revoked | approved |
 */
export const REVIEW_TRANSITIONS: Record<ReviewDecision, readonly ReviewStatus[]> = {
  approve: ['pending', 'rejected'],
  reject: ['pending'],
  revoke: ['approved', 'pending'],
  restore: ['rejected', 'revoked'],
};

/** 每个 decision 的目标态 */
const REVIEW_TARGET: Record<ReviewDecision, ReviewStatus> = {
  approve: 'approved',
  reject: 'rejected',
  revoke: 'revoked',
  restore: 'approved',
};

export interface ReviewTransition {
  ok: boolean;
  /** ok=true 时为新状态 */
  next: ReviewStatus | null;
  /** ok=false 时为当前态允许的 decision 列表（直接进 400 details） */
  allowed: readonly ReviewDecision[];
}

/** 当前态是否允许该 decision（同态也算不允许：approved→approve 无意义，返回 400） */
export function canReview(current: string, decision: ReviewDecision): boolean {
  return reviewTransition(current, decision).ok;
}

/** 状态流转判定（唯一实现） */
export function reviewTransition(current: string, decision: ReviewDecision): ReviewTransition {
  const from = (REVIEW_TRANSITIONS[decision] ?? []) as readonly string[];
  if (!from.includes(current)) {
    const allowed = (Object.keys(REVIEW_TRANSITIONS) as ReviewDecision[]).filter((d) =>
      (REVIEW_TRANSITIONS[d] as readonly string[]).includes(current),
    );
    return { ok: false, next: null, allowed };
  }
  return { ok: true, next: REVIEW_TARGET[decision], allowed: [] };
}

/** 该 decision 的落库目标态（不校验合法性，调用前先 reviewTransition） */
export function targetStatusOf(decision: ReviewDecision): ReviewStatus {
  return REVIEW_TARGET[decision];
}

// ---------------------------------------------------------------- 自动升级 pending

/** 命中即 pending 的硬标记 */
export const FORCE_PENDING_FLAG = 'impossible_speed';

/** 风险标记数达到这个阈值也升 pending（契约 §3） */
export const PENDING_FLAG_THRESHOLD = 2;

/**
 * 签到完成时的初始审批态：
 * 命中 `impossible_speed`，或本次风险标记数 ≥ 2 → pending；其余 approved。
 * 入参是已去重的风险标签数组。
 */
export function reviewStatusForRisks(risks: readonly string[]): ReviewStatus {
  const flags = [...new Set(risks.filter((flag) => !!flag))];
  if (flags.includes(FORCE_PENDING_FLAG)) return 'pending';
  if (flags.length >= PENDING_FLAG_THRESHOLD) return 'pending';
  return 'approved';
}

/** 该审批态是否计入「到场」（明细与统计口径：只统计 approved） */
export function countsAsAttended(status: string): boolean {
  return status === 'approved';
}
