import { z } from 'zod';
import { ACTIVITY_STATUSES, checkinPolicySchema, scorePolicySchema } from '@classplus/shared';

/**
 * 活动域入参校验。
 * 契约 §2 里 PATCH 只允许改 title/description/startAt/endAt/checkinPolicy/scorePolicy，
 * 这里就按白名单收，多传的字段被 zod strip 掉（不会误改 classCode/type）。
 */

/** 前端清空输入框会传 `''`，统一当成「没传」 */
const blank = (value: unknown) => (value === '' || value === 'null' ? undefined : value);

const queryString = z.preprocess(blank, z.string().trim().max(64).optional());
const queryDate = z.preprocess(blank, z.coerce.date().optional());
const queryStatus = z.preprocess(
  blank,
  z.enum(ACTIVITY_STATUSES).optional(),
);
const queryInt = (min: number, max: number, fallback: number) =>
  z.preprocess(
    blank,
    z.coerce.number().int().min(min).max(max).default(fallback),
  );

export const listActivitiesQuerySchema = z.object({
  classCode: queryString,
  /** 'true' 只返回可签到的活动（签到页用）；'false' 只返回纯报名型活动 */
  checkinEnabled: z.enum(['true', 'false']).optional(),
  /**
   * 'true' 只返回「可报名」的活动：纯报名型（checkinEnabled=false）或已建过组别的。
   * 报名页用它，避免把纯签到课程列进报名下拉。
   */
  signupable: z.enum(['true', 'false']).optional(),
  status: queryStatus,
  from: queryDate,
  to: queryDate,
  q: queryString,
  page: queryInt(1, 1_000_000, 1),
  size: queryInt(1, 200, 20),
});
export type ListActivitiesQuery = z.infer<typeof listActivitiesQuerySchema>;

export const updateActivitySchema = z
  .object({
    title: z.string().trim().min(1).max(128).optional(),
    description: z.preprocess(
      (v) => (v === '' ? null : v),
      z.string().max(2000).nullable().optional(),
    ),
    startAt: z.coerce.date().optional(),
    endAt: z.coerce.date().optional(),
    checkinPolicy: checkinPolicySchema.partial().optional(),
    scorePolicy: scorePolicySchema.partial().optional(),
    /**
     * 改活动用途（签到 ↔ 纯报名）。
     * 只允许在「还没有任何签到记录」时改，否则原来的签到数据会变成
     * 一个「不接受签到」的活动名下的孤儿记录。校验在 service 里。
     */
    checkinEnabled: z.boolean().optional(),
    /** 报名活动：每人最多报几个组别（0 = 不限） */
    signupMaxGroups: z.number().int().min(0).max(50).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: '没有需要更新的字段' });
export type UpdateActivityInput = z.infer<typeof updateActivitySchema>;
