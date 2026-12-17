/** 待办域 query key —— 复用基座 `lib/query.ts` 的规范键 */

import { queryKeys } from '@/lib/query';
import type { TodoScope } from './types';

export const todoKeys = {
  /** GET /todos?classCode&scope&status&page */
  list: (classCode: string | null, scope: TodoScope, status: string, page: number) =>
    queryKeys.todos(classCode, scope, status, page),
  /** `['todos']` 前缀 */
  listPrefix: queryKeys.todosPrefix,
  /** GET /todos/summary */
  summary: (classCode: string | null) => queryKeys.todoSummary(classCode),
  /** 指派对象下拉 */
  assignees: (classCode: string | null) => queryKeys.persons(classCode),
};
