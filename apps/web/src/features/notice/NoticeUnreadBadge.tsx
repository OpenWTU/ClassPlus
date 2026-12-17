import { cn } from '@/lib/cn';
import { useUnreadNoticeCount } from './hooks';

/**
 * 未读数红点。
 *
 * 基座 `AppShell`（禁止改动）里的侧栏「通知」项和底栏入口目前没有徽标位；
 * 主控只要在外壳里插一行 `<NoticeUnreadBadge />` 即可复用同一份取数逻辑
 * （`GET /notices/unread-count`，staleTime 20s，切换班级自动换 key）。
 */
export function NoticeUnreadBadge({
  className,
  max = 99,
  dotOnly = false,
}: {
  className?: string;
  /** 超过这个数显示 `99+` */
  max?: number;
  /** 只要一个小红点，不带数字 */
  dotOnly?: boolean;
}) {
  const { data: count = 0 } = useUnreadNoticeCount();
  if (count <= 0) return null;

  if (dotOnly) {
    return (
      <span
        aria-label={`${count} 条未读通知`}
        className={cn('inline-block size-1.5 shrink-0 rounded-full bg-danger', className)}
      />
    );
  }

  return (
    <span
      aria-label={`${count} 条未读通知`}
      className={cn(
        'inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-white tabular-nums',
        className,
      )}
    >
      {count > max ? `${max}+` : count}
    </span>
  );
}
