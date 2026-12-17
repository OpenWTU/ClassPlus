import { z } from 'zod';

/**
 * 签到域的表单校验。
 * 基座 `src/lib/schemas.ts` 是全局通用校验，这里放业务表单专用 schema，
 * 字段规则对齐 `packages/shared/src/index.ts` 的 `createActivitySchema` / `checkinPolicySchema`。
 */

export const newActivitySchema = z
  .object({
    title: z.string().trim().min(1, '请输入活动标题').max(128, '标题最长 128 字'),
    type: z.enum(['course', 'selfstudy', 'event']),
    startAt: z.string().min(1, '请选择开始时间'),
    endAt: z.string().min(1, '请选择结束时间'),
    windowMin: z.coerce
      .number({ invalid_type_error: '请输入签到窗口分钟数' })
      .int('请输入整数')
      .min(1, '至少 1 分钟')
      .max(600, '最多 600 分钟'),
    methods: z.array(z.enum(['qr', 'passcode'])).min(1, '至少选择一种签到方式'),
    eventPoints: z.coerce
      .number({ invalid_type_error: '请输入计分分值' })
      .int('请输入整数')
      .min(0, '不能小于 0')
      .max(100, '最多 100 分'),
  })
  .refine(
    (value) => {
      const start = new Date(value.startAt).getTime();
      const end = new Date(value.endAt).getTime();
      return Number.isFinite(start) && Number.isFinite(end) && end > start;
    },
    { path: ['endAt'], message: '结束时间必须晚于开始时间' },
  );

export type NewActivityValues = z.infer<typeof newActivitySchema>;

/** 班委改判：备注可选，最长 200（对齐 `manualMarkSchema`） */
export const manualMarkFormSchema = z.object({
  status: z.enum(['present', 'late', 'early', 'leave', 'absent']),
  remark: z.string().max(200, '备注最多 200 字').optional(),
});

/**
 * 改判（契约 A1，`PATCH /activities/:id/checkins/:rid`）：
 * **只改判定不改时间**。后端 `overrideSchema` 直接复用 `CHECKIN_STATUSES`，
 * 已存在的 `early` 记录也可以改回其它状态，所以这里与后端保持同一枚举。
 */
export const overrideStatusFormSchema = z.object({
  status: z.enum(['present', 'late', 'early', 'leave', 'absent']),
  note: z.string().trim().max(200, '说明最多 200 字').optional(),
});

export type OverrideStatusValues = z.infer<typeof overrideStatusFormSchema>;

/** 学生补签申请（契约 A3）：原因 2–200 字且必填 */
export const overrideRequestFormSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(2, '请至少写 2 个字说明原因')
    .max(200, '原因最多 200 字'),
});

export type OverrideRequestValues = z.infer<typeof overrideRequestFormSchema>;
