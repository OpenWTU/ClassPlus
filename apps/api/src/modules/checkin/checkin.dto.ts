import { z } from 'zod';
import { CHECKIN_STATUSES, SNO_RE, checkinSchema, manualMarkSchema } from '@classplus/shared';
import type { CheckinInput } from '@classplus/shared';

/** 签到域入参 */

const blank = (value: unknown) => (value === '' || value === 'null' ? undefined : value);

/**
 * `GET /checkin/todo` 的入参。
 *
 * `classCode` 可省略：省略时按"我所有工作区"返回（App 侧就是这么用的，
 * 它要一次看到全部待办）。网页传当前选中的工作区 —— 否则切换班级后
 * 页面还在显示上一个班的活动（2026-12-09 实测到的 bug）。
 */
export const todoQuerySchema = z.object({
  classCode: z.preprocess(blank, z.string().trim().max(32).optional()),
});
export type TodoQuery = z.infer<typeof todoQuerySchema>;

export const mineQuerySchema = z.object({
  limit: z.preprocess(blank, z.coerce.number().int().min(1).max(100).default(20)),
  /** 分页偏移（「我的记录」完整列表用；只给 limit 的老调用不受影响） */
  offset: z.preprocess(blank, z.coerce.number().int().min(0).default(0)),
  /** 可选：只看某个班（默认全部工作区） */
  classCode: z.preprocess(blank, z.string().trim().max(32).optional()),
  /** 可选：按状态筛选（已到/迟到/请假），不传则全部 */
  status: z.preprocess(blank, z.enum(['present', 'late', 'leave', 'absent', 'early']).optional()),
});
export type MineQuery = z.infer<typeof mineQuerySchema>;

/** 可选数字：表单/URL 里的空串与 'null' 都当没传 */
const optionalNumber = (message: string) =>
  z.preprocess(
    (value) => (value === '' || value === 'null' || value === null ? undefined : value),
    z.coerce.number({ invalid_type_error: message }).finite(message).optional(),
  );

/**
 * 自助签到入参 = shared `checkinSchema` + 定位字段。
 *
 * `packages/shared` 不能改，所以坐标精度在域内补：
 * - `lat/lng` 覆盖成带范围校验的宽松数字（字符串数字也收，浏览器 geolocation 偶发给字符串）
 * - `accuracy` 是新增字段（契约 §2：浏览器上报的定位精度，米）
 */
export const selfCheckinSchema = checkinSchema.extend({
  lat: optionalNumber('纬度格式不正确'),
  lng: optionalNumber('经度格式不正确'),
  accuracy: optionalNumber('定位精度格式不正确'),
  /**
   * 个人反向码（`method='reverse_qr'` 时必填）：班委扫学生出示的码后代登记。
   * 服务端从令牌里解出学号，不接受客户端直接指定学号。
   */
  userToken: z.preprocess(blank, z.string().trim().max(200).optional()),
  /**
   * 调用方声明的方式。目前只用于识别 `reverse_qr`（班委扫学生码）；
   * 其余方式仍由凭证类型自动推断（resolveCredential），这里不参与判定。
   */
  method: z.preprocess(blank, z.enum(['reverse_qr']).optional()),
}).superRefine((value, ctx) => {
  const hasLat = typeof value.lat === 'number';
  const hasLng = typeof value.lng === 'number';
  if (hasLat !== hasLng) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [hasLat ? 'lng' : 'lat'],
      message: '经纬度必须成对出现',
    });
    return;
  }
  if (hasLat && (value.lat! < -90 || value.lat! > 90)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lat'], message: '纬度超出 ±90' });
  }
  if (hasLng && (value.lng! < -180 || value.lng! > 180)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lng'], message: '经度超出 ±180' });
  }
  if (typeof value.accuracy === 'number' && value.accuracy < 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['accuracy'], message: '精度不能为负数' });
  }
});

/** POST /activities/:id/checkin-ticket —— 外部扫码落地后换取登录缓冲票据 */
export const scanTicketSchema = z.object({
  token: z.string().trim().min(4).max(64),
});
export type ScanTicketInput = z.infer<typeof scanTicketSchema>;

/** 自助签到入参（shared CheckinInput 的超集，多了 accuracy） */
export type SelfCheckinInput = z.infer<typeof selfCheckinSchema> & Pick<CheckinInput, 'direction'>;

export type ManualMarkInput = z.infer<typeof manualMarkSchema>;

/** POST /activities/:id/checkins/:rid/review */
export const reviewDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject', 'revoke', 'restore']),
  note: z.preprocess(blank, z.string().trim().max(200).optional()),
});
export type ReviewInput = z.infer<typeof reviewDecisionSchema>;

/**
 * PATCH /activities/:id/checkins/:rid —— 改判（契约 A1）
 *
 * 只允许 `status` / `remark`：`checkedAt` / `method` / `operatorSno` 一个字都不能改，
 * 否则「导出里的签到时间」立刻变成班委改判的时间，整张表的可信度就没了。
 * `note` 只进审计，不落库到记录上（记录上已有 `reviewNote` 归审批用）。
 */
export const overrideSchema = z
  .object({
    status: z.enum(CHECKIN_STATUSES).optional(),
    /** 空串 = 清空备注（前端清空输入框就是传 ''） */
    remark: z.preprocess(
      (value) => (value === '' ? null : value),
      z.string().max(200).nullable().optional(),
    ),
    note: z.preprocess(blank, z.string().trim().max(200).optional()),
  })
  .refine((value) => value.status !== undefined || value.remark !== undefined, {
    message: 'status 与 remark 至少要给一个',
  });
export type OverrideInput = z.infer<typeof overrideSchema>;

/**
 * POST /activities/:id/checkins/batch —— 批量代签（契约 A2）
 * 逐人独立处理，失败不影响他人；`snos` 上限 200，去重后执行。
 */
export const batchMarkSchema = z.object({
  direction: z.enum(['in', 'out']).default('in'),
  snos: z.array(z.string().regex(SNO_RE)).min(1).max(200),
  note: z.preprocess(blank, z.string().trim().max(200).optional()),
});
export type BatchMarkInput = z.infer<typeof batchMarkSchema>;

/**
 * POST /activities/:id/overrides —— 补签申请（契约 A3）
 * 学生只能给自己提；带 `sno` 就是班委代提（service 里二次判权）。
 */
export const overrideRequestSchema = z.object({
  direction: z.enum(['in', 'out']).default('in'),
  reason: z.string().trim().min(2).max(200),
  sno: z.preprocess(blank, z.string().regex(SNO_RE).optional()),
});
export type OverrideRequestInput = z.infer<typeof overrideRequestSchema>;

/** GET /activities/:id/overrides?reviewStatus=pending|approved|rejected|revoked|all */
export const overridesQuerySchema = z.object({
  reviewStatus: z.preprocess(
    blank,
    z.enum(['pending', 'approved', 'rejected', 'revoked', 'all']).default('pending'),
  ),
});
export type OverridesQuery = z.infer<typeof overridesQuerySchema>;

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}
