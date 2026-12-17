import { z } from 'zod';
import { CLASS_CODE_RE, SNO_RE } from '@classplus/shared';

/**
 * 待办域入参校验（契约 §8）。
 *
 * 契约的 POST body 里没有 classCode，和 score 域一样用 `?classCode=` 查询参数落点班级，
 * 缺省取当前用户第一个工作区（见 todo.access.resolveClassCode）。
 */

export const TODO_KINDS = ['personal', 'class'] as const;
export type TodoKind = (typeof TODO_KINDS)[number];

export const TODO_STATUSES = ['open', 'done', 'cancelled'] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];

export const TODO_SCOPES = ['my', 'class', 'all'] as const;
export type TodoScope = (typeof TODO_SCOPES)[number];

/** 前端清空输入框会传 `''`，统一当成「没传」 */
const blank = (value: unknown) => (value === '' ? undefined : value);

const queryString = z.preprocess(blank, z.string().trim().max(64).optional());
const queryInt = (min: number, max: number, fallback: number) =>
  z.preprocess(blank, z.coerce.number().int().min(min).max(max).default(fallback));

/** null 放在 union 前面：否则 z.coerce.date() 会把 null 当 1970-01-01 */
const editableDate = z.preprocess(blank, z.union([z.null(), z.coerce.date()]).optional());

export const todoWriteQuerySchema = z.object({
  classCode: z.preprocess(blank, z.string().trim().regex(CLASS_CODE_RE).optional()),
});
export type TodoWriteQuery = z.infer<typeof todoWriteQuerySchema>;

/** GET /todos?classCode&status&scope&page&size */
export const listTodosQuerySchema = z.object({
  classCode: z.preprocess(blank, z.string().trim().regex(CLASS_CODE_RE).optional()),
  status: z.preprocess(blank, z.enum(TODO_STATUSES).optional()),
  scope: z.preprocess(blank, z.enum(TODO_SCOPES).default('my')),
  page: queryInt(1, 1_000_000, 1),
  size: queryInt(1, 200, 20),
});
export type ListTodosQuery = z.infer<typeof listTodosQuerySchema>;

/** GET /todos/summary?classCode= */
export const todoSummaryQuerySchema = z.object({
  classCode: z.preprocess(blank, z.string().trim().regex(CLASS_CODE_RE).optional()),
});
export type TodoSummaryQuery = z.infer<typeof todoSummaryQuerySchema>;

/** POST /todos */
export const createTodoSchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(200),
  description: z.preprocess(
    (v) => (v === '' ? null : v),
    z.string().max(2000).nullable().optional(),
  ),
  kind: z.enum(TODO_KINDS).optional().default('personal'),
  assigneeSno: z.preprocess(blank, z.string().trim().regex(SNO_RE).nullable().optional()),
  dueAt: editableDate,
  priority: z.preprocess(blank, z.coerce.number().int().min(1).max(3).default(2)),
});
export type CreateTodoInput = z.infer<typeof createTodoSchema>;

/** PATCH /todos/:id —— 只允许改标题/描述/截止/优先级 */
export const updateTodoSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.preprocess(
      (v) => (v === '' ? null : v),
      z.string().max(2000).nullable().optional(),
    ),
    dueAt: editableDate,
    priority: z.preprocess(blank, z.coerce.number().int().min(1).max(3).optional()),
  })
  .refine((v) => Object.keys(v).length > 0, { message: '没有需要更新的字段' });
export type UpdateTodoInput = z.infer<typeof updateTodoSchema>;
