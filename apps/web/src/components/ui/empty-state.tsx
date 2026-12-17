import { Inbox } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface EmptyStateProps {
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
}

export function EmptyState({
  title = '暂无数据',
  description,
  icon,
  action,
  size = 'md',
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        size === 'sm' ? 'gap-1.5 py-8' : 'gap-2 py-14',
        className,
      )}
    >
      <div
        className={cn(
          'flex items-center justify-center rounded-full bg-surface-2 text-fg-subtle',
          size === 'sm' ? 'size-9' : 'size-12',
        )}
      >
        {icon ?? <Inbox className={size === 'sm' ? 'size-4' : 'size-5'} aria-hidden />}
      </div>
      <p className={cn('font-medium text-fg', size === 'sm' ? 'text-[13px]' : 'text-sm')}>{title}</p>
      {description ? (
        <p className="max-w-xs text-[12px] leading-relaxed text-fg-subtle">{description}</p>
      ) : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
