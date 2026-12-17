import { Paperclip, Pin } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/cn';
import { categoryMeta, formatRelative } from './meta';
import type { NoticeRow } from './types';

export interface NoticeCardProps {
  notice: NoticeRow;
  onOpen: (notice: NoticeRow) => void;
  /** 强调样式；默认按 `notice.isRead` 自动判定 */
  emphasis?: 'auto' | 'unread' | 'read';
  /** 显示「已读 N/M」（只有班委视图需要，学生看这个只是干扰） */
  showReadStat?: boolean;
}

/**
 * 通知卡片。未读与已读是**两种版式**，不是同一个版式换个颜色：
 *  - 未读：左侧 3px 品牌竖条 + 标题半粗 + 两行摘要 + 分类徽章；
 *  - 已读：无竖条、标题中等灰、不占摘要高度 —— 扫一眼就知道不用管它。
 * 分类（公告/紧急/活动/积分/文件）一律用徽章表达，不再占一排 tab。
 */
export function NoticeCard({ notice, onOpen, emphasis = 'auto', showReadStat = false }: NoticeCardProps) {
  const meta = categoryMeta(notice.category);
  const unread = emphasis === 'auto' ? !notice.isRead : emphasis === 'unread';
  const excerpt = notice.excerpt || notice.content || '';

  return (
    <button
      type="button"
      onClick={() => onOpen(notice)}
      className={cn(
        'group relative w-full overflow-hidden rounded-card border text-left transition-[border-color,box-shadow,background-color] duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/45 focus-visible:ring-offset-2 focus-visible:ring-offset-bg',
        unread
          ? 'border-brand/30 bg-surface shadow-card hover:border-brand/55'
          : 'border-border bg-surface-2/40 hover:border-border-strong hover:bg-surface',
      )}
    >
      {unread ? (
        <span className="absolute inset-y-0 left-0 w-[3px] bg-brand" aria-hidden />
      ) : null}

      <div className={cn('px-3 py-2.5', unread && 'pl-3.5')}>
        <div className="flex items-start justify-between gap-2">
          <h3
            className={cn(
              'min-w-0 flex-1 break-words text-[14px] leading-snug',
              unread ? 'font-semibold text-fg' : 'font-medium text-fg-muted',
            )}
          >
            {notice.title}
          </h3>
          <span className="shrink-0 pt-0.5 text-[11px] tabular-nums text-fg-subtle">
            {formatRelative(notice.publishedAt ?? notice.createdAt)}
          </span>
        </div>

        {unread && excerpt ? (
          <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-fg-muted">{excerpt}</p>
        ) : null}

        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {notice.pinned ? (
            <Badge tone="warning" className="gap-0.5">
              <Pin className="size-2.5" aria-hidden />
              置顶
            </Badge>
          ) : null}
          <Badge tone={meta.tone} dot={notice.category === 'urgent'}>
            {meta.label}
          </Badge>
          {notice.attachments.length > 0 ? (
            <span className="inline-flex items-center gap-0.5 text-[11px] text-fg-subtle">
              <Paperclip className="size-3" aria-hidden />
              {notice.attachments.length}
            </span>
          ) : null}
          {showReadStat && notice.totalMembers > 0 ? (
            <span className="text-[11px] tabular-nums text-fg-subtle">
              已读 {notice.readCount}/{notice.totalMembers}
            </span>
          ) : null}
          <span className="ml-auto truncate text-[11px] text-fg-subtle">
            {notice.authorName || notice.authorSno || '未知作者'}
          </span>
        </div>
      </div>
    </button>
  );
}
