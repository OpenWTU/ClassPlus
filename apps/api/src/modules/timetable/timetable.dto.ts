import { z } from 'zod';
import { CLASS_CODE_RE } from '@classplus/shared';
import { isValidISODate } from './timetable.date';

/**
 * 课表域入参（契约 §9）。所有写操作都在 controller 上过 `ZodPipe`。
 *
 * 约定：
 * - 日期一律 `YYYY-MM-DD`（上海日历日，service 再转 `@db.Date`），
 * - 时间一律 `HH:MM`，
 * - 数字用 `z.coerce`，query 里的字符串与 body 里的 number 都能吃。
 */

const classCode = z.string().trim().regex(CLASS_CODE_RE, '班级编码不合法');
const isoDate = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, '日期格式应为 YYYY-MM-DD')
  /* 2026-02-30 这类格式正确但不存在的日期不能静默滚到 3 月 */
  .refine((value) => isValidISODate(value), '日期不存在');
const clock = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式应为 HH:MM');
const idText = z.string().trim().regex(/^\d{1,19}$/, 'ID 不合法');

// --------------------------------------------------------------- 查询

export const weekQuerySchema = z.object({
  /** 契约写作 `?classCode&week`；缺省时按 JWT 里的第一个班级工作区兜底（契约里 today/periods 没写 classCode） */
  classCode: classCode.optional(),
  /** 缺省按当前教学周；显式传入时按学期起点换算 7 天窗口 */
  week: z.coerce.number().int().min(1).max(30).optional(),
});
export type WeekQuery = z.infer<typeof weekQuerySchema>;

export const classQuerySchema = z.object({
  classCode: classCode.optional(),
  /** `YYYY-MM-DD`：不传就是今天。传了可以提前给明天的课发签到。 */
  date: isoDate.optional(),
});
export type ClassQuery = z.infer<typeof classQuerySchema>;

// --------------------------------------------------------------- 节次时间表

const periodItem = z.object({
  period: z.coerce.number().int().min(1).max(14),
  startTime: clock,
  endTime: clock,
});

export const putPeriodsSchema = z
  .object({
    /** 与前端一致：classCode 走 query 也行，service 的 resolveClassCode 会兜底 */
    classCode: classCode.optional(),
    /** 批量覆盖：先清空本班再整体写入 */
    periods: z.array(periodItem).max(14),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<number>();
    value.periods.forEach((item, index) => {
      if (seen.has(item.period)) {
        ctx.addIssue({ code: 'custom', path: ['periods', index, 'period'], message: '节次重复' });
      }
      seen.add(item.period);
      if (item.endTime <= item.startTime) {
        ctx.addIssue({
          code: 'custom',
          path: ['periods', index, 'endTime'],
          message: '结束时间必须晚于开始时间',
        });
      }
    });
  });
export type PutPeriodsInput = z.infer<typeof putPeriodsSchema>;

// --------------------------------------------------------------- 课程 slot

const slotFields = z.object({
  classCode: classCode.optional(),
  name: z.string().trim().min(1).max(100),
  teacher: z.string().trim().max(64).nullish(),
  location: z.string().trim().max(100).nullish(),
  /** 教学楼签到点：新建签到活动时可一键带出 */
  fenceLat: z.coerce.number().min(-90).max(90).nullish(),
  fenceLng: z.coerce.number().min(-180).max(180).nullish(),
  fenceRadius: z.coerce.number().int().min(10).max(5000).nullish(),
  weekday: z.coerce.number().int().min(1).max(7),
  startPeriod: z.coerce.number().int().min(1).max(14),
  endPeriod: z.coerce.number().int().min(1).max(14),
  weekParity: z.enum(['all', 'odd', 'even']).default('all'),
  weekStart: z.coerce.number().int().min(1).max(30).default(1),
  weekEnd: z.coerce.number().int().min(1).max(30).default(20),
  color: z.string().trim().max(20).nullish(),
  note: z.string().trim().max(200).nullish(),
});

export const createSlotSchema = slotFields
  .refine((v) => v.endPeriod >= v.startPeriod, {
    message: '结束节次不能早于开始节次',
    path: ['endPeriod'],
  })
  .refine((v) => v.weekEnd >= v.weekStart, {
    message: '结束周不能早于开始周',
    path: ['weekEnd'],
  });
export type CreateSlotInput = z.infer<typeof createSlotSchema>;

/** PATCH 允许只改一部分；合并后再校验 endPeriod/weekEnd 与冲突 */
export const updateSlotSchema = slotFields.omit({ classCode: true }).partial();
export type UpdateSlotInput = z.infer<typeof updateSlotSchema>;

// --------------------------------------------------------------- 调课 / 停课 / 补课

export const changeKinds = ['cancel', 'swap', 'add'] as const;
export type ChangeKindInput = (typeof changeKinds)[number];

export const createChangeSchema = z
  .object({
    classCode: classCode.optional(),
    date: isoDate,
    kind: z.enum(changeKinds),
    /** cancel / swap 必填：被调整的模板课（前端类型是 `string | null`，null 视为未传） */
    slotId: idText.nullish(),
    /** cancel: {reason} / swap: {toDate,toStartPeriod,toEndPeriod} / add: 完整课程信息 */
    payload: z.record(z.unknown()).nullish(),
  })
  .superRefine((value, ctx) => {
    if (value.kind !== 'add' && !value.slotId) {
      ctx.addIssue({ code: 'custom', path: ['slotId'], message: `${value.kind} 需要指定 slotId` });
    }
    if (value.kind === 'swap') {
      const payload = value.payload ?? {};
      if (typeof payload.toDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(payload.toDate)) {
        ctx.addIssue({
          code: 'custom',
          path: ['payload', 'toDate'],
          message: 'swap 需要 payload.toDate（YYYY-MM-DD）',
        });
      }
      if (typeof payload.toStartPeriod !== 'number' || typeof payload.toEndPeriod !== 'number') {
        ctx.addIssue({
          code: 'custom',
          path: ['payload', 'toStartPeriod'],
          message: 'swap 需要 payload.toStartPeriod / toEndPeriod',
        });
      }
    }
    if (value.kind === 'add') {
      const payload = value.payload ?? {};
      if (typeof payload.name !== 'string' || !payload.name.trim()) {
        ctx.addIssue({ code: 'custom', path: ['payload', 'name'], message: 'add 需要 payload.name' });
      }
      if (typeof payload.startPeriod !== 'number' || typeof payload.endPeriod !== 'number') {
        ctx.addIssue({
          code: 'custom',
          path: ['payload', 'startPeriod'],
          message: 'add 需要 payload.startPeriod / endPeriod',
        });
      }
    }
  });
export type CreateChangeInput = z.infer<typeof createChangeSchema>;

// --------------------------------------------------------------- 学期起点

export const putTermSchema = z.object({ classCode: classCode.optional(), startDate: isoDate });
export type PutTermInput = z.infer<typeof putTermSchema>;
