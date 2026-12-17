/**
 * 大屏动态码（live challenge）识别 —— 纯函数，无 DB / 无 Nest。
 *
 * 为什么不能只看「expiresAt 还没到 + 创建时间很新」：
 *   静态二维码（`ActivityService.issueQrCode()`）最短 TTL 也是 60 秒，而大屏码
 *   固定 30 秒轮换。静态码签发后的第 31–59 秒里，`expiresAt <= now+30s`、
 *   `expiresAt > now`、`createdAt >= now-60s` 三条会同时成立，于是静态码被
 *   `ensureLiveChallenge()` 当成当前大屏码返回：大屏倒计时与 30 秒轮换全部失真。
 *
 * 判定码的**签发 TTL**（expiresAt − createdAt）即可区分：大屏码签发时就是
 * 30 秒窗口，静态码不短于 60 秒。给数据库/应用时钟留 5 秒容差，仍与 60 秒有
 * 足够间隔。迁移数据里时区错位造成的「几小时长码」也会被这一条挡掉。
 */

/** 大屏一次性码：30 秒轮换，剩余不足 5 秒就提前换新（契约 §4） */
export const LIVE_WINDOW_SECONDS = 30;
export const LIVE_ROTATE_AHEAD_MS = 5_000;
/** 大屏码签发时的有效期（毫秒） */
export const LIVE_CHALLENGE_TTL_MS = LIVE_WINDOW_SECONDS * 1000;
/** DB now() 与应用时钟的容差：只放宽大屏码识别，远小于静态码最短 60 秒 */
export const LIVE_CHALLENGE_CLOCK_SKEW_MS = 5_000;

export interface LiveChallengeLike {
  expiresAt: Date;
  createdAt: Date;
}

/** 是否是仍在有效期内、且签发 TTL 属于「大屏窗口」的码 */
export function isLiveChallenge(candidate: LiveChallengeLike, nowMs: number): boolean {
  const expires = candidate.expiresAt.getTime();
  const created = candidate.createdAt.getTime();
  if (!Number.isFinite(expires) || !Number.isFinite(created)) return false;
  if (expires <= nowMs) return false;
  // 剩余有效期不可能超过一个完整窗口（迁移数据里时区错位会把过期时间推远）
  if (expires > nowMs + LIVE_CHALLENGE_TTL_MS) return false;
  // 签发 TTL 必须是一个大屏窗口；静态码最短 60 秒，永远不满足
  return expires - created <= LIVE_CHALLENGE_TTL_MS + LIVE_CHALLENGE_CLOCK_SKEW_MS;
}

/** 当前码是否还能继续复用（剩余 >= 5 秒才复用，否则提前换新） */
export function isReusableLiveChallenge(candidate: LiveChallengeLike, nowMs: number): boolean {
  if (!isLiveChallenge(candidate, nowMs)) return false;
  return candidate.expiresAt.getTime() - nowMs >= LIVE_ROTATE_AHEAD_MS;
}

/** 从候选（已按 id 倒序）中挑出最新的、可复用的大屏码 */
export function pickReusableLiveChallenge<T extends LiveChallengeLike>(
  candidates: readonly T[],
  nowMs: number,
): T | null {
  for (const candidate of candidates) {
    if (isReusableLiveChallenge(candidate, nowMs)) return candidate;
  }
  return null;
}
