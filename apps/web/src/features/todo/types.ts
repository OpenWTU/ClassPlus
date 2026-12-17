/**
 * 待办域前端类型 —— 对齐 `docs/07-API契约-通知待办课表.md` §8 与 Prisma `Todo`。
 *
 * 语义提醒（契约原文）：
 *  - `kind=class` 且 `assigneeSno=null` = 「全班待办」，任何人完成即算（按人记第一人）；
 *  - `overdue = status==='open' && dueAt < now`，由后端算好，前端只展示。
 */

export type TodoKind = 'personal' | 'class';
export type TodoStatus = 'open' | 'done' | 'cancelled';
export type TodoPriority = 1 | 2 | 3;
export type TodoScope = 'my' | 'class';

export interface TodoRow {
  id: string;
  title: string;
  description: string | null;
  kind: TodoKind | string;
  /** null = 全班待办（仅 kind=class 时允许） */
  assigneeSno: string | null;
  assigneeName: string | null;
  dueAt: string | null;
  priority: TodoPriority | number;
  status: TodoStatus | string;
  doneAt: string | null;
  doneBySno: string | null;
  createdBySno: string;
  createdByName: string | null;
  overdue: boolean;
  createdAt: string;
}

export interface TodoListResult {
  items: TodoRow[];
  total: number;
  page: number;
  size: number;
}

export interface TodoSummary {
  mine: { open: number; overdue: number; done: number };
  class: { open: number; overdue: number };
}

export interface CreateTodoPayload {
  title: string;
  description?: string;
  kind?: TodoKind;
  assigneeSno?: string | null;
  dueAt?: string | null;
  priority?: TodoPriority;
}

/**
 * `PATCH /todos/:id` —— 后端 `updateTodoSchema` 只放行四个字段：
 * title / description / dueAt / priority（`kind` 与 `assigneeSno` 改不了，
 * 正好也符合「改错标题和截止时间」的诉求）。`description: null` = 清空描述，
 * `dueAt: null` = 去掉截止时间。
 */
export interface UpdateTodoPayload {
  title?: string;
  description?: string | null;
  dueAt?: string | null;
  priority?: TodoPriority;
}

/** 指派对象下拉用的成员（来自 GET /identity/persons） */
export interface AssigneeOption {
  sno: string;
  name: string;
  role: string;
}
