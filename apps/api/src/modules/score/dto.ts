import { z } from 'zod';
import { SNO_RE, createLeaveSchema, leaveActionSchema, manualScoreSchema } from '@classplus/shared';

/** shared 里已有的 body schema 直接复用，这里只做类型导出 */
export type ManualScoreBody = z.infer<typeof manualScoreSchema>;
export type CreateLeaveBody = z.infer<typeof createLeaveSchema>;
export type LeaveActionBody = z.infer<typeof leaveActionSchema>;
export { manualScoreSchema, createLeaveSchema, leaveActionSchema };

/** 积分/请假域入参。能复用 shared 的（manualScoreSchema/createLeaveSchema/leaveActionSchema）直接复用。 */

const page = z.coerce.number().int().min(1).default(1);
const size = z.coerce.number().int().min(1).max(200).default(20);

/** GET /score/me?classCode= */
export const scoreMeQuerySchema = z.object({
  classCode: z.string().max(32).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export type ScoreMeQuery = z.infer<typeof scoreMeQuerySchema>;

/** GET /score/ledger?classCode&page&size&sno= */
export const ledgerQuerySchema = z.object({
  classCode: z.string().max(32).optional(),
  sno: z.string().regex(SNO_RE).optional(),
  page,
  size,
});
export type LedgerQuery = z.infer<typeof ledgerQuerySchema>;

/** POST /score/entries?classCode= */
export const manualQuerySchema = z.object({
  classCode: z.string().max(32).optional(),
});
export type ManualQuery = z.infer<typeof manualQuerySchema>;

export const LEAVE_STATUSES = ['pending', 'officer_approved', 'approved', 'rejected', 'cancelled'] as const;

/** GET /leaves?classCode&status&page&size */
export const leaveListQuerySchema = z.object({
  classCode: z.string().max(32).optional(),
  status: z.enum(LEAVE_STATUSES).optional(),
  sno: z.string().regex(SNO_RE).optional(),
  page,
  size,
});
export type LeaveListQuery = z.infer<typeof leaveListQuerySchema>;

/** POST /leaves?classCode= */
export const leaveCreateQuerySchema = z.object({
  classCode: z.string().max(32).optional(),
});
export type LeaveCreateQuery = z.infer<typeof leaveCreateQuerySchema>;
