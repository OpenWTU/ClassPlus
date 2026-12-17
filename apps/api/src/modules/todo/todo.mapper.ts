import type { Todo } from '@classplus/db';

/**
 * 待办对外序列化。
 *
 * BigInt 主键统一转 string（Prisma 的 BigInt 直接进 JSON.stringify 会抛 TypeError）；
 * DateTime 保持 Date，交给 Nest 输出 ISO。
 * `overdue` 由后端算：`status=open && dueAt < now`（前端不再自己比时间，避免时区差）。
 */

export interface TodoItem {
  id: string;
  classCode: string;
  title: string;
  description: string | null;
  kind: string;
  assigneeSno: string | null;
  assigneeName: string | null;
  dueAt: Date | null;
  priority: number;
  status: string;
  doneAt: Date | null;
  doneBySno: string | null;
  createdBySno: string;
  createdByName: string;
  overdue: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface TodoNames {
  assigneeName?: string | null;
  createdByName?: string | null;
}

/** overdue 口径唯一实现处：只有 open 且有 dueAt 且已过期才算 */
export function isOverdue(todo: { status: string; dueAt: Date | null }, now: Date = new Date()): boolean {
  return todo.status === 'open' && !!todo.dueAt && todo.dueAt.getTime() < now.getTime();
}

export function serializeTodo(todo: Todo, names: TodoNames = {}, now: Date = new Date()): TodoItem {
  return {
    id: String(todo.id),
    classCode: todo.classCode,
    title: todo.title,
    description: todo.description ?? null,
    kind: todo.kind,
    assigneeSno: todo.assigneeSno ?? null,
    assigneeName: todo.assigneeSno ? (names.assigneeName ?? todo.assigneeSno) : null,
    dueAt: todo.dueAt ?? null,
    priority: todo.priority,
    status: todo.status,
    doneAt: todo.doneAt ?? null,
    doneBySno: todo.doneBySno ?? null,
    createdBySno: todo.createdBySno,
    createdByName: names.createdByName ?? todo.createdBySno,
    overdue: isOverdue(todo, now),
    createdAt: todo.createdAt,
    updatedAt: todo.updatedAt,
  };
}
