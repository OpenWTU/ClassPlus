import { z } from 'zod';
import { REGISTRATION_STATUSES, SIGNUP_MODES, registerSchema } from '@classplus/shared';

/**
 * 报名域入参。能复用 shared 的一律复用；shared 里没有的（PATCH 组别、审核动作、分页查询）
 * 在本文件定义，避免反向改动 packages/shared。
 */

/** PATCH /groups/:gid —— createGroupSchema 的全字段可选版 */
export const updateGroupSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  description: z.string().max(255).optional(),
  capacity: z.number().int().min(0).max(10000).optional(),
  mode: z.enum(SIGNUP_MODES).optional(),
  perUserLimit: z.number().int().min(1).max(10).optional(),
  allowWaitlist: z.boolean().optional(),
  mutexKey: z.string().max(32).optional(),
  sortOrder: z.number().int().optional(),
});
export type UpdateGroupInput = z.infer<typeof updateGroupSchema>;

/** POST /groups/:gid/register —— 契约里 groupId 在路径上，body 里不需要 */
export const registerBodySchema = registerSchema.omit({ groupId: true });
export type RegisterBody = z.infer<typeof registerBodySchema>;

/** POST /registrations/:id/review */
export const reviewSchema = z.object({
  action: z.enum(['approve', 'reject']),
  note: z.string().max(255).optional(),
});
export type ReviewInput = z.infer<typeof reviewSchema>;

/** GET /signup/mine */
export const mineQuerySchema = z.object({
  classCode: z.string().optional(),
  status: z.enum(REGISTRATION_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type MineQuery = z.infer<typeof mineQuerySchema>;

/** 组别删除/改小校验用 */
export const groupIdParam = z.object({ gid: z.string().regex(/^\d+$/, 'id 必须是数字') });
