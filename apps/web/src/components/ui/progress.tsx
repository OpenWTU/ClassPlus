import { cn } from '@/lib/cn';

export interface ProgressProps {
  value: number;
  max?: number;
  tone?: 'brand' | 'accent' | 'success' | 'warning' | 'danger';
  size?: 'sm' | 'md';
  showValue?: boolean;
  label?: string;
  className?: string;
}

const TONES = {
  brand: 'bg-brand',
  accent: 'bg-accent',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
} as const;

export function Progress({
  value,
  max = 100,
  tone = 'brand',
  size = 'md',
  showValue = false,
  label,
  className,
}: ProgressProps) {
  const safeMax = max <= 0 ? 100 : max;
  const pct = Math.min(100, Math.max(0, (value / safeMax) * 100));
  return (
    <div className={cn('w-full', className)}>
      {(label || showValue) && (
        <div className="mb-1 flex items-center justify-between text-[12px] text-fg-muted">
          <span className="truncate">{label}</span>
          {showValue ? (
            <span className="tabular-nums">
              {Math.round(value)}
              {max !== 100 ? ` / ${max}` : '%'}
            </span>
          ) : null}
        </div>
      )}
      <div
        className={cn('w-full overflow-hidden rounded-full bg-surface-2', size === 'sm' ? 'h-1.5' : 'h-2')}
        role="progressbar"
        aria-valuenow={Math.round(value)}
        aria-valuemin={0}
        aria-valuemax={safeMax}
      >
        <div
          className={cn('h-full rounded-full transition-[width] duration-300', TONES[tone])}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
