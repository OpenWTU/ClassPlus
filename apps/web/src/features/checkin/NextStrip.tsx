import { CalendarClock, MoonStar } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/cn';

/**
 * 「下一场」条（设计方案 §二 构件 4）。
 *
 * 结论卡与折叠区之间的过渡。没有它的话，签到完眼睛往下走直接撞到
 * 「其它活动 · 12 个」，叙事是断的——人不知道自己接下来该干嘛。
 *
 * 数据从 `GET /checkin/todo` 的 `nextAt` 和 `phase=before` 的条目来，
 * 这里只负责渲染，不做时间计算。
 */
export interface NextStripProps {
  /** 下一场活动名；没有下一场时传 null */
  title: string | null;
  /** 「14:00 开始 · 13:45 可签」这类副文案 */
  detail?: string | null;
  /** 「还有 25 分钟」；不传则不显示徽章 */
  countdown?: string | null;
  className?: string;
}

export function NextStrip({ title, detail, countdown, className }: NextStripProps) {
  if (!title) {
    return (
      <div
        className={cn(
          'flex items-center gap-2.5 rounded-card border border-border bg-surface px-4 py-3',
          className,
        )}
      >
        <MoonStar className="size-4 shrink-0 text-fg-subtle" aria-hidden />
        <p className="text-[13px] text-fg-muted">今天没有更多安排了</p>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 rounded-card border border-border bg-surface px-4 py-3',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <CalendarClock className="size-4 shrink-0 text-brand" aria-hidden />
        <div className="min-w-0">
          <p className="truncate text-[13px] font-medium text-fg">下一场 · {title}</p>
          {detail ? <p className="truncate text-[11px] text-fg-subtle">{detail}</p> : null}
        </div>
      </div>
      {countdown ? (
        <Badge tone="brand" className="shrink-0">
          {countdown}
        </Badge>
      ) : null}
    </div>
  );
}
