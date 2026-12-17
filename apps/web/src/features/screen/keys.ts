/**
 * 大屏域的 query key。
 *
 * 前缀仍然是 `['activity', id, …]`，与基座 `lib/query.ts` 的 `activity(id)` 同前缀，
 * 所以签到页做 `invalidateQueries({ queryKey: ['activity', id] })` 时能连带刷到大屏
 * （反之亦然），不需要在 lib 里加键。
 */

export const screenKeys = {
  live: (activityId: string) => ['activity', activityId, 'live'] as const,
  livePrefix: ['activity'] as const,
};
