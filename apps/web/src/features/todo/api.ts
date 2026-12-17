/**
 * 待办域接口封装。classCode 走 query（与既有模块一致），body 只放契约字段。
 */

import { api } from '@/lib/api';
import type {
  AssigneeOption,
  CreateTodoPayload,
  TodoListResult,
  TodoPriority,
  TodoRow,
  TodoScope,
  TodoStatus,
  TodoSummary,
  UpdateTodoPayload,
} from './types';

export interface ListTodosParams {
  classCode?: string;
  scope?: TodoScope;
  status?: TodoStatus | 'all';
  page?: number;
  size?: number;
}

const num = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

export function normalizeTodo(raw: Record<string, unknown>): TodoRow {
  const priority = num(raw.priority, 2);
  return {
    id: String(raw.id ?? ''),
    title: typeof raw.title === 'string' ? raw.title : '（无标题）',
    description: typeof raw.description === 'string' ? raw.description : null,
    kind: typeof raw.kind === 'string' ? raw.kind : 'personal',
    assigneeSno: typeof raw.assigneeSno === 'string' ? raw.assigneeSno : null,
    assigneeName: typeof raw.assigneeName === 'string' ? raw.assigneeName : null,
    dueAt: (raw.dueAt as string | null | undefined) ?? null,
    priority: (priority === 1 || priority === 3 ? priority : 2) as TodoPriority,
    status: typeof raw.status === 'string' ? raw.status : 'open',
    doneAt: (raw.doneAt as string | null | undefined) ?? null,
    doneBySno: typeof raw.doneBySno === 'string' ? raw.doneBySno : null,
    createdBySno: typeof raw.createdBySno === 'string' ? raw.createdBySno : '',
    createdByName: typeof raw.createdByName === 'string' ? raw.createdByName : null,
    overdue: Boolean(raw.overdue),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
  };
}

export const todoApi = {
  /** GET /todos?classCode&scope&status&page&size */
  async list(params: ListTodosParams = {}): Promise<TodoListResult> {
    const raw = await api.get<Record<string, unknown>>('/todos', {
      query: {
        classCode: params.classCode,
        scope: params.scope ?? 'my',
        status: params.status && params.status !== 'all' ? params.status : undefined,
        page: params.page ?? 1,
        size: params.size ?? 50,
      },
    });
    const items = Array.isArray(raw.items)
      ? raw.items.map((item) => normalizeTodo(item as Record<string, unknown>))
      : [];
    return {
      items,
      total: num(raw.total, items.length),
      page: num(raw.page, params.page ?? 1),
      size: num(raw.size, params.size ?? 50),
    };
  },

  /** GET /todos/summary —— 顶部 4 张卡 */
  async summary(classCode?: string): Promise<TodoSummary> {
    const raw = await api.get<Record<string, unknown>>('/todos/summary', { query: { classCode } });
    const mine = (raw.mine ?? {}) as Record<string, unknown>;
    const klass = (raw.class ?? {}) as Record<string, unknown>;
    return {
      mine: {
        open: num(mine.open),
        overdue: num(mine.overdue),
        done: num(mine.done),
      },
      class: {
        open: num(klass.open),
        overdue: num(klass.overdue),
      },
    };
  },

  /** POST /todos */
  async create(payload: CreateTodoPayload, classCode?: string): Promise<TodoRow> {
    const raw = await api.post<Record<string, unknown>>('/todos', payload, {
      query: { classCode },
    });
    return normalizeTodo(raw);
  },

  /** PATCH /todos/:id —— 创建者 或 class_admin（只改标题/描述/截止/优先级） */
  async update(id: string, payload: UpdateTodoPayload): Promise<TodoRow> {
    const raw = await api.patch<Record<string, unknown>>(`/todos/${id}`, payload);
    return normalizeTodo(raw);
  },

  /** POST /todos/:id/done —— 指派对象或创建者 */
  done(id: string): Promise<unknown> {
    return api.post(`/todos/${id}/done`);
  },

  /** POST /todos/:id/reopen */
  reopen(id: string): Promise<unknown> {
    return api.post(`/todos/${id}/reopen`);
  },

  /** DELETE /todos/:id —— 取消（status=cancelled） */
  cancel(id: string): Promise<unknown> {
    return api.del(`/todos/${id}`);
  },

  /** GET /identity/persons —— 指派对象下拉（一次取 200 人足够一个班） */
  async assignees(classCode?: string): Promise<AssigneeOption[]> {
    const raw = await api.get<Record<string, unknown>>('/identity/persons', {
      query: { classCode, page: 1, size: 200 },
    });
    const items = Array.isArray(raw.items) ? raw.items : [];
    const out: AssigneeOption[] = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const sno = typeof obj.sno === 'string' ? obj.sno : '';
      if (!sno) continue;
      out.push({
        sno,
        name: typeof obj.name === 'string' && obj.name ? obj.name : sno,
        role: typeof obj.role === 'string' ? obj.role : 'student',
      });
    }
    return out;
  },
};
