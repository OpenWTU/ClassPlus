import type { Notice } from '@classplus/db';

/**
 * 通知对外序列化。
 *
 * 铁律：Prisma 的 BigInt 主键不能直接进 JSON.stringify（会抛 TypeError），
 * 所有 id 在这里统一转 string；DateTime 保持 Date，交给 Nest 的 JSON 序列化输出 ISO。
 *
 * 列表不下发正文（`content` 只在详情里），只给 `excerpt`（正文前 80 字、折叠换行）。
 */

export interface NoticeAttachment {
  path: string;
  name: string;
}

/** 汇总口径：已读数 / 全班人数 / 我是否已读 */
export interface NoticeCounts {
  readCount?: number;
  totalMembers?: number;
  isRead?: boolean;
  /** 作者姓名（person 字典里查不到时回退学号） */
  authorName?: string;
}

export interface NoticeItemBase {
  id: string;
  classCode: string;
  title: string;
  category: string;
  pinned: boolean;
  status: string;
  authorSno: string;
  authorName: string;
  publishedAt: Date | null;
  expiresAt: Date | null;
  attachments: NoticeAttachment[];
  readCount: number;
  totalMembers: number;
  isRead: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** 列表项：没有 content，只有 excerpt */
export interface NoticeListItem extends NoticeItemBase {
  excerpt: string;
}

/** 详情：有 content */
export interface NoticeDetail extends NoticeItemBase {
  content: string;
  excerpt: string;
}

const EXCERPT_LEN = 80;

/** 正文前 80 字：换行/连续空白折叠成单空格，避免列表行高乱跳 */
export function excerptOf(content: string, limit = EXCERPT_LEN): string {
  const flat = (content ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > limit ? flat.slice(0, limit) : flat;
}

/** attachments 是 Json 列：脏数据一律过滤掉，前端拿到的永远是 {path,name}[] */
export function normalizeAttachments(value: unknown): NoticeAttachment[] {
  if (!Array.isArray(value)) return [];
  const items: NoticeAttachment[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object') continue;
    const path = (row as { path?: unknown }).path;
    const name = (row as { name?: unknown }).name;
    if (typeof path !== 'string' || !path.trim()) continue;
    items.push({ path, name: typeof name === 'string' && name.trim() ? name : path.split('/').pop() || path });
  }
  return items;
}

function baseOf(notice: Notice, counts: NoticeCounts): NoticeItemBase {
  return {
    id: String(notice.id),
    classCode: notice.classCode,
    title: notice.title,
    category: notice.category,
    pinned: notice.pinned,
    status: notice.status,
    authorSno: notice.authorSno,
    authorName: counts.authorName ?? notice.authorSno,
    publishedAt: notice.publishedAt ?? null,
    expiresAt: notice.expiresAt ?? null,
    attachments: normalizeAttachments(notice.attachments),
    readCount: counts.readCount ?? 0,
    totalMembers: counts.totalMembers ?? 0,
    isRead: counts.isRead ?? false,
    createdAt: notice.createdAt,
    updatedAt: notice.updatedAt,
  };
}

/** 列表项：正文只给前 80 字 */
export function serializeNoticeListItem(notice: Notice, counts: NoticeCounts = {}): NoticeListItem {
  return { ...baseOf(notice, counts), excerpt: excerptOf(notice.content) };
}

/** 详情：带完整正文 */
export function serializeNoticeDetail(notice: Notice, counts: NoticeCounts = {}): NoticeDetail {
  return {
    ...baseOf(notice, counts),
    content: notice.content,
    excerpt: excerptOf(notice.content),
  };
}
