/**
 * refresh reuse detection 的纯策略（可单测，不依赖数据库）。
 *
 * 背景：客户端网络重试 / 后台并发刷新可能拿刚轮换掉的 refresh 再来一次。
 * 这种“刚轮换就重放”的合法抖动，只拒绝该请求，不吊销整条家族；
 * 超过宽限期再重放才视为盗用，吊销同一条轮换家族（不影响其它登录）。
 */
export const REUSE_GRACE_MS = 10_000;

export function isRecentRotationGrace(
  revokedAt: Date | null | undefined,
  revokedReason: string | null | undefined,
  now: number = Date.now(),
  graceMs: number = REUSE_GRACE_MS,
): boolean {
  if (revokedReason !== 'rotated' || !revokedAt) return false;
  const elapsed = now - revokedAt.getTime();
  return elapsed >= 0 && elapsed < graceMs;
}

/** 只有明确被轮换过的旧 token 才做重放吊销；登出/全踢的旧 token 不牵连别人 */
export function shouldRevokeFamilyOnReplay(
  revokedAt: Date | null | undefined,
  revokedReason: string | null | undefined,
  now: number = Date.now(),
  graceMs: number = REUSE_GRACE_MS,
): boolean {
  if (!revokedAt) return false;
  if (!revokedReason) return true;
  if (revokedReason !== 'rotated') return false;
  return now - revokedAt.getTime() >= graceMs;
}
