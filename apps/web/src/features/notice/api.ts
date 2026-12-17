/**
 * 通知域接口封装 —— 路径一律相对 `/api`（基座 `api.ts` 的约定）。
 *
 * 写操作的 `classCode` 走 **query**（与本仓既有模块一致：`POST /score/entries?classCode=`），
 * body 只放契约里列出的字段。
 */

import { api } from '@/lib/api';
import type {
  CreateNoticePayload,
  NoticeAttachment,
  NoticeListResult,
  NoticeReadPerson,
  NoticeReadsResult,
  NoticeRow,
  UnreadCountResult,
  UpdateNoticePayload,
} from './types';

export interface ListNoticesParams {
  classCode?: string;
  category?: string;
  q?: string;
  page?: number;
  size?: number;
}

/* -------------------------------------------------------------------------- */
/* 归一化：后端还在实现中，字段可能缺省/形态轻微漂移，这里统一兜底              */
/* -------------------------------------------------------------------------- */

function normalizeAttachments(raw: unknown): NoticeAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: NoticeAttachment[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      if (item) out.push({ path: item, name: item.split('/').pop() ?? item });
      continue;
    }
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const path = typeof obj.path === 'string' ? obj.path : '';
      const name =
        typeof obj.name === 'string' && obj.name ? obj.name : (path.split('/').pop() ?? '附件');
      if (path) out.push({ path, name });
    }
  }
  return out;
}

export function normalizeNotice(raw: Record<string, unknown>): NoticeRow {
  const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  return {
    id: String(raw.id ?? ''),
    title: typeof raw.title === 'string' ? raw.title : '（无标题）',
    content: typeof raw.content === 'string' ? raw.content : null,
    excerpt: typeof raw.excerpt === 'string' ? raw.excerpt : null,
    category: typeof raw.category === 'string' ? raw.category : 'general',
    pinned: Boolean(raw.pinned),
    status: typeof raw.status === 'string' ? raw.status : 'published',
    authorSno: typeof raw.authorSno === 'string' ? raw.authorSno : '',
    authorName: typeof raw.authorName === 'string' ? raw.authorName : '',
    publishedAt: (raw.publishedAt as string | null | undefined) ?? null,
    expiresAt: (raw.expiresAt as string | null | undefined) ?? null,
    attachments: normalizeAttachments(raw.attachments),
    readCount: num(raw.readCount),
    totalMembers: num(raw.totalMembers),
    isRead: Boolean(raw.isRead),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

function normalizePeople(raw: unknown): NoticeReadPerson[] {
  if (!Array.isArray(raw)) return [];
  const out: NoticeReadPerson[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      out.push({ sno: item, name: item });
      continue;
    }
    if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      const sno = typeof obj.sno === 'string' ? obj.sno : String(obj.personSno ?? obj.id ?? '');
      if (!sno) continue;
      out.push({
        sno,
        name: typeof obj.name === 'string' && obj.name ? obj.name : sno,
        readAt: (obj.readAt as string | null | undefined) ?? null,
      });
    }
  }
  return out;
}

/** 已读名单接口的形态兜底：{read,unread} / {reads,...} / {items:[{sno,read}]} */
export function normalizeReads(raw: unknown, fallbackTotal = 0): NoticeReadsResult {
  const data = (raw ?? {}) as Record<string, unknown>;
  const read = normalizePeople(data.read ?? data.reads ?? data.readList);
  let unread = normalizePeople(data.unread ?? data.unreadList ?? data.unreads);

  // 单数组形态：每条自带 read 布尔
  if (read.length === 0 && unread.length === 0 && Array.isArray(data.items)) {
    for (const item of data.items) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const person = normalizePeople([obj])[0];
      if (!person) continue;
      if (obj.read || obj.isRead) read.push(person);
      else unread.push(person);
    }
  }

  const readCount = typeof data.readCount === 'number' ? data.readCount : read.length;
  const totalMembers =
    typeof data.totalMembers === 'number'
      ? data.totalMembers
      : read.length + unread.length || fallbackTotal;

  return { read, unread, readCount, totalMembers };
}

/* -------------------------------------------------------------------------- */
/* 接口                                                                        */
/* -------------------------------------------------------------------------- */

export const noticeApi = {
  /** GET /notices —— 已发布未过期，置顶优先 + publishedAt 倒序 */
  async list(params: ListNoticesParams = {}): Promise<NoticeListResult> {
    const raw = await api.get<Record<string, unknown>>('/notices', {
      query: {
        classCode: params.classCode,
        category: params.category,
        q: params.q,
        page: params.page ?? 1,
        size: params.size ?? 20,
      },
    });
    const items = Array.isArray(raw.items)
      ? raw.items.map((item) => normalizeNotice(item as Record<string, unknown>))
      : [];
    return {
      items,
      total: typeof raw.total === 'number' ? raw.total : items.length,
      page: typeof raw.page === 'number' ? raw.page : (params.page ?? 1),
      size: typeof raw.size === 'number' ? raw.size : (params.size ?? 20),
    };
  },

  /** GET /notices/:id —— **打开即写已读回执**（幂等） */
  async detail(id: string): Promise<NoticeRow> {
    const raw = await api.get<Record<string, unknown>>(`/notices/${id}`);
    return normalizeNotice(raw);
  },

  /** GET /notices/unread-count */
  unreadCount(classCode?: string): Promise<UnreadCountResult> {
    return api.get<UnreadCountResult>('/notices/unread-count', { query: { classCode } });
  },

  /** GET /notices/:id/reads —— 班委：已读 + 未读名单 */
  async reads(id: string, fallbackTotal = 0): Promise<NoticeReadsResult> {
    const raw = await api.get<unknown>(`/notices/${id}/reads`);
    return normalizeReads(raw, fallbackTotal);
  },

  /** POST /notices —— class_officer 及以上 */
  async create(payload: CreateNoticePayload, classCode?: string): Promise<NoticeRow> {
    const raw = await api.post<Record<string, unknown>>('/notices', payload, {
      query: { classCode },
    });
    return normalizeNotice(raw);
  },

  /**
   * PATCH /notices/:id —— 作者 或 class_admin（后端按作者判定，不带 classCode 参数）。
   * 只传改动字段；`expiresAt: null` 才是「清空过期时间」。
   */
  async update(id: string, payload: UpdateNoticePayload): Promise<NoticeRow> {
    const raw = await api.patch<Record<string, unknown>>(`/notices/${id}`, payload);
    return normalizeNotice(raw);
  },

  /** DELETE /notices/:id —— 作者 或 class_admin，后端软删（已读回执与统计一并失效） */
  remove(id: string): Promise<unknown> {
    return api.del(`/notices/${id}`);
  },
};
