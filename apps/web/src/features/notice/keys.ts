/**
 * 通知域 query key —— 直接复用基座 `lib/query.ts` 里的规范键，
 * 保证 `invalidateQueries({ queryKey: ['notices'] })` 这类前缀刷新能连带命中。
 */

import { queryKeys } from '@/lib/query';

export const noticeKeys = {
  /** GET /notices?classCode&category&q&page&size */
  list: (classCode: string | null, category: string, q: string, page: number) =>
    queryKeys.notices(classCode, category, q, page),
  /** `['notices']` 前缀：发布 / 标记已读后一次刷掉全部筛选组合 */
  listPrefix: queryKeys.noticesPrefix,
  /** GET /notices/unread-count */
  unread: (classCode: string | null) => queryKeys.unreadNotices(classCode),
  /** GET /notices/:id */
  detail: (id: string) => queryKeys.notice(id),
  /** GET /notices/:id/reads */
  reads: (id: string) => queryKeys.noticeReads(id),
};
