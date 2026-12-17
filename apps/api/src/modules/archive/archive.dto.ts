import { z } from 'zod';

export const archiveQuerySchema = z.object({
  classCode: z.string().trim().regex(/^\d{6,12}$/).optional(),
  days: z.coerce.number().int().min(1).max(90).optional(),
});
export type ArchiveQuery = z.infer<typeof archiveQuerySchema>;

/** 东八区日历日；不仅校验格式，也拒绝 2026-02-30 这类会被 Date 顺延的假日期 */
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00+08:00`);
    if (Number.isNaN(d.getTime())) return false;
    const cst = new Date(d.getTime() + 8 * 3600_000);
    return (
      `${cst.getUTCFullYear()}-${String(cst.getUTCMonth() + 1).padStart(2, '0')}-${String(
        cst.getUTCDate(),
      ).padStart(2, '0')}` === s
    );
  }, '日期不合法');

export const archiveRunSchema = z.object({
  classCode: z.string().trim().regex(/^\d{6,12}$/).optional(),
  /** 归档哪一天（YYYY-MM-DD，东八区）；不传就是昨天 */
  date: isoDay.optional(),
  /** true = 已归档的跳过（默认）；false = 覆盖重导 */
  skipExisting: z.boolean().optional(),
});
export type ArchiveRunInput = z.infer<typeof archiveRunSchema>;
