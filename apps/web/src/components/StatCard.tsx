import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Card } from './ui/card';
import { Skeleton } from './ui/skeleton';

export interface StatCardProps {
  label: ReactNode;
  value: ReactNode;
  /** 单位/后缀，如 `人`、`分` */
  unit?: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  /** 蓝色/青色点缀，默认 brand */
  tone?: 'brand' | 'accent' | 'success' | 'warning' | 'danger';
  loading?: boolean;
  onClick?: () => void;
  className?: string;
}

const TONE: Record<NonNullable<StatCardProps['tone']>, string> = {
  brand: 'bg-brand-soft text-brand',
  accent: 'bg-accent-soft text-accent',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
};

export function StatCard({
  label,
  value,
  unit,
  hint,
  icon,
  tone = 'brand',
  loading = false,
  onClick,
  className,
}: StatCardProps) {
  return (
    <Card
      padding="sm"
      interactive={Boolean(onClick)}
      onClick={onClick}
      className={cn('flex items-start gap-3', className)}
    >
      {icon ? (
        <span
          className={cn(
            'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-[10px]',
            TONE[tone],
          )}
          aria-hidden
        >
          {icon}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] text-fg-muted">{label}</p>
        {loading ? (
          <Skeleton className="mt-1.5 h-6 w-16" />
        ) : (
          <p className="mt-0.5 flex items-baseline gap-1">
            <span className="text-[22px] font-semibold leading-tight tabular-nums text-fg">{value}</span>
            {unit ? <span className="text-[12px] text-fg-subtle">{unit}</span> : null}
          </p>
        )}
        {hint ? <p className="mt-0.5 truncate text-[11px] text-fg-subtle">{hint}</p> : null}
      </div>
    </Card>
  );
}
