import { z } from 'zod';

/** 通知发布表单（前端本地校验，后端仍会用自己的 zod schema 再校验一遍） */
export const publishNoticeSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, '请输入标题')
    .max(200, '标题最多 200 字'),
  content: z
    .string()
    .trim()
    .min(1, '请输入正文')
    .max(20000, '正文最多 20000 字'),
  category: z.enum(['general', 'urgent', 'activity', 'score', 'file']),
  pinned: z.boolean(),
  /** `datetime-local` 的原始值；空串 = 不过期 */
  expiresAt: z.string(),
});
export type PublishNoticeValues = z.infer<typeof publishNoticeSchema>;
