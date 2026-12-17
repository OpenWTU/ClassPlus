import { z } from 'zod';

/**
 * 新建待办表单。
 * `kind=class` 需要班委，`assigneeSno` 留空 = 全班待办；个人待办恒指派给自己。
 */
export const newTodoSchema = z.object({
  title: z.string().trim().min(1, '请输入待办标题').max(200, '标题最多 200 字'),
  description: z.string().max(2000, '描述最多 2000 字'),
  kind: z.enum(['personal', 'class']),
  /** 空串 = 全班待办（仅班级待办可选） */
  assigneeSno: z.string(),
  dueAt: z.string(),
  priority: z.enum(['1', '2', '3']),
});

export type NewTodoValues = z.infer<typeof newTodoSchema>;
