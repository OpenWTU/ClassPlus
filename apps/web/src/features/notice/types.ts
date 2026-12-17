/**
 * 通知域前端类型 —— 逐字段对齐 `docs/07-API契约-通知待办课表.md` §7
 * 与 `packages/db/prisma/schema.prisma` 的 Notice / NoticeRead 模型。
 *
 * 注意（后端仍在实现中）：契约里 `attachments` 是 `{path,name}[]`，
 * 列表项不含 `content`（只给 `excerpt`），详情才带正文。
 * 这里的字段全部按「可能缺失」声明，读的时候用 `??` 兜底。
 */

export type NoticeCategory = 'general' | 'urgent' | 'activity' | 'score' | 'file';

export type NoticeStatus = 'draft' | 'published' | 'archived';

export interface NoticeAttachment {
  path: string;
  name: string;
}

export interface NoticeRow {
  id: string;
  title: string;
  /** 列表接口不返回，详情才有 */
  content?: string | null;
  /** 列表接口给的正文摘要（前 80 字） */
  excerpt?: string | null;
  category: NoticeCategory | string;
  pinned: boolean;
  status: NoticeStatus | string;
  authorSno: string;
  authorName: string;
  publishedAt: string | null;
  expiresAt: string | null;
  attachments: NoticeAttachment[];
  /** 已读人数 */
  readCount: number;
  /** 班级在册人数（分母） */
  totalMembers: number;
  /** 当前用户是否已读 */
  isRead: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NoticeListResult {
  items: NoticeRow[];
  total: number;
  page: number;
  size: number;
}

export interface UnreadCountResult {
  count: number;
}

/** 已读/未读名单里的一个人（后端可能只给 sno，name 做兜底） */
export interface NoticeReadPerson {
  sno: string;
  name: string;
  readAt?: string | null;
}

export interface NoticeReadsResult {
  read: NoticeReadPerson[];
  unread: NoticeReadPerson[];
  readCount: number;
  totalMembers: number;
}

export interface CreateNoticePayload {
  title: string;
  content: string;
  category?: NoticeCategory;
  pinned?: boolean;
  expiresAt?: string | null;
  attachments?: NoticeAttachment[];
}

/**
 * `PATCH /notices/:id` —— 后端 `updateNoticeSchema` 是**全可选**的
 * （title / content / category / pinned / expiresAt / attachments，且要求至少传一个），
 * 多传的字段会被 zod strip，所以这里只用「改哪些传哪些」的写法。
 * `attachments` 页面上没有编辑入口，编辑时一律不传 → 保住原有附件。
 */
export interface UpdateNoticePayload {
  title?: string;
  content?: string;
  category?: NoticeCategory;
  pinned?: boolean;
  expiresAt?: string | null;
  attachments?: NoticeAttachment[];
}
