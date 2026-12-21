import { z } from 'zod';

/**
 * 管理总览 / 我的出勤率 入参（契约 A8、A9）。
 *
 * `classCode` 在 `/overview` 是必填：总览是「某个班的作业面」，没有班级就没有分母；
 * 在 `/me/attendance` 允许省略——学生端卡片只知道自己是谁，省略时按他所有
 * active 在册班级聚合（显式传 `classCode` 时严格按该班算）。
 */

const blank = (value: unknown) => (value === '' || value === 'null' ? undefined : value);

export const overviewQuerySchema = z.object({
  classCode: z.string().trim().min(1).max(32),
});
export type OverviewQuery = z.infer<typeof overviewQuerySchema>;

export const meAttendanceQuerySchema = z.object({
  classCode: z.preprocess(blank, z.string().trim().min(1).max(32).optional()),
});
export type MeAttendanceQuery = z.infer<typeof meAttendanceQuerySchema>;

export const digestQuerySchema = z.object({
  classCode: z.string().trim().min(1).max(32),
  days: z.coerce.number().int().refine((v) => v === 7 || v === 30 || v === 90, {
    message: 'days 仅支持 7、30 或 90',
  }).default(7),
});
export type DigestQuery = z.infer<typeof digestQuerySchema>;
