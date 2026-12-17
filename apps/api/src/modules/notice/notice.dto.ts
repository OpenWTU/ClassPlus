import { z } from 'zod';
import { CLASS_CODE_RE } from '@classplus/shared';

/**
 * 通知域入参校验（契约 §7）。
 *
 * 注意：契约的 POST body 里没有 classCode，和 score 域一样用 `?classCode=` 查询参数落点班级，
 * 缺省取当前用户第一个工作区（见 notice.access.resolveClassCode）。
 */

export const NOTICE_CATEGORIES = ['general', 'urgent', 'activity', 'score', 'file'] as const;
export type NoticeCategory = (typeof NOTICE_CATEGORIES)[number];

/** 前端清空输入框会传 `''`，统一当成「没传」 */
const blank = (value: unknown) => (value === '' ? undefined : value);

const queryString = z.preprocess(blank, z.string().trim().max(64).optional());
const queryInt = (min: number, max: number, fallback: number) =>
  z.preprocess(blank, z.coerce.number().int().min(min).max(max).default(fallback));

/** null 排在前面的 union：避免 z.coerce.date() 把 null 变成 1970-01-01 */
const editableDate = z.preprocess(blank, z.union([z.null(), z.coerce.date()]).optional());

export const noticeAttachmentSchema = z.object({
  path: z.string().trim().min(1).max(512),
  name: z.string().trim().min(1).max(255),
});
export type NoticeAttachmentInput = z.infer<typeof noticeAttachmentSchema>;

/** POST /notices?classCode= */
export const noticeWriteQuerySchema = z.object({
  classCode: z.preprocess(blank, z.string().trim().regex(CLASS_CODE_RE).optional()),
});
export type NoticeWriteQuery = z.infer<typeof noticeWriteQuerySchema>;

/** GET /notices?classCode&category&q&page&size */
export const listNoticesQuerySchema = z.object({
  classCode: z.preprocess(blank, z.string().trim().regex(CLASS_CODE_RE).optional()),
  category: z.preprocess(blank, z.enum(NOTICE_CATEGORIES).optional()),
  q: queryString,
  page: queryInt(1, 1_000_000, 1),
  size: queryInt(1, 200, 20),
});
export type ListNoticesQuery = z.infer<typeof listNoticesQuerySchema>;

/** GET /notices/unread-count?classCode= */
export const unreadCountQuerySchema = z.object({
  classCode: z.preprocess(blank, z.string().trim().regex(CLASS_CODE_RE).optional()),
});
export type UnreadCountQuery = z.infer<typeof unreadCountQuerySchema>;

/** POST /notices */
export const createNoticeSchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(200),
  content: z.string().trim().min(1, '正文不能为空').max(20000),
  category: z.enum(NOTICE_CATEGORIES).optional().default('general'),
  pinned: z.boolean().optional().default(false),
  expiresAt: editableDate,
  attachments: z.array(noticeAttachmentSchema).max(20).optional(),
});
export type CreateNoticeInput = z.infer<typeof createNoticeSchema>;

/** PATCH /notices/:id —— 只允许白名单字段，多传的被 zod strip */
export const updateNoticeSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    content: z.string().trim().min(1).max(20000).optional(),
    category: z.enum(NOTICE_CATEGORIES).optional(),
    pinned: z.boolean().optional(),
    expiresAt: editableDate,
    attachments: z.array(noticeAttachmentSchema).max(20).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: '没有需要更新的字段' });
export type UpdateNoticeInput = z.infer<typeof updateNoticeSchema>;

/**
 * 批量标记已读。
 *
 * 用在"点开通知"这个动作上：客户端只知道"用户点了一条通知"，
 * 而那条通知之前的若干条其实也一并看过了 —— 逐条 GET 详情太啰嗦，
 * 一次把 `id <= upToId` 的全部标记更贴近真实阅读行为。
 */
export const markReadSchema = z.object({
  classCode: z.string().min(1).optional(),
  /** 标记到这一条为止（含）。不传则标记该班全部已发布通知 */
  upToId: z.union([z.string(), z.number()]).optional(),
});
export type MarkReadInput = z.infer<typeof markReadSchema>;
