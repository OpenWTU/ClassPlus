import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * 统一响应式页面容器：
 * 保证全站 19 个路由页面在手机 / 平板 / 桌面三端拥有一致的呼吸感、间距节奏与阅读宽度。
 */
export interface PageContainerProps {
  children: ReactNode;
  maxWidth?: 'default' | 'narrow' | 'wide';
  className?: string;
}

const MAX_WIDTH: Record<NonNullable<PageContainerProps['maxWidth']>, string> = {
  narrow: 'mx-auto max-w-3xl',
  default: 'mx-auto max-w-6xl',
  wide: 'mx-auto max-w-7xl',
};

export function PageContainer({
  children,
  maxWidth = 'default',
  className,
}: PageContainerProps) {
  return (
    <div className={cn('space-y-4 sm:space-y-5', MAX_WIDTH[maxWidth], className)}>
      {children}
    </div>
  );
}

/**
 * 统一工具与筛选条：
 * - 手机端纵向堆叠或自然换行，杜绝按钮/输入框挤出屏幕
 * - 桌面端左右分布，左筛选、右操作，层次清晰
 */
export interface FilterBarProps {
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function FilterBar({ children, actions, className }: FilterBarProps) {
  return (
    <div
      className={cn(
        'flex flex-col gap-2.5 rounded-[14px] border border-border bg-surface p-3 shadow-sm sm:flex-row sm:flex-wrap sm:items-center sm:justify-between',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{children}</div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{actions}</div>
      ) : null}
    </div>
  );
}

/**
 * 快速胶囊切换条（移动端触控友好，最小点击高度 36px，支持横向滚动不折断）。
 */
export interface QuickPillOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

export interface QuickPillsProps<T extends string> {
  options: QuickPillOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  'aria-label'?: string;
}

export function QuickPills<T extends string>({
  options,
  value,
  onChange,
  className,
  'aria-label': ariaLabel,
}: QuickPillsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        'flex max-w-full items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        className,
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              'inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[12.5px] font-medium transition-colors',
              active
                ? 'border-brand/40 bg-brand-soft text-brand shadow-sm'
                : 'border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg',
            )}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined ? (
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[11px] tabular-nums leading-none',
                  active ? 'bg-brand/15 text-brand' : 'bg-surface-2 text-fg-subtle',
                )}
              >
                {opt.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 多端响应式指标条（手机 2 列，平板/桌面 3-4 列；支持点击作为快捷筛选器）。
 */
export interface MetricItem {
  key: string;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'neutral' | 'brand' | 'success' | 'warning' | 'danger';
  active?: boolean;
  onClick?: () => void;
}

const METRIC_TONE: Record<NonNullable<MetricItem['tone']>, string> = {
  neutral: 'text-fg',
  brand: 'text-brand',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

export function MetricStrip({
  items,
  columns = 4,
  className,
}: {
  items: MetricItem[];
  columns?: 2 | 3 | 4;
  className?: string;
}) {
  const gridCols =
    columns === 2
      ? 'grid-cols-2'
      : columns === 3
        ? 'grid-cols-2 sm:grid-cols-3'
        : 'grid-cols-2 lg:grid-cols-4';

  return (
    <div className={cn('grid gap-2.5 sm:gap-3', gridCols, className)}>
      {items.map((item) => {
        const Tag = item.onClick ? 'button' : 'div';
        return (
          <Tag
            key={item.key}
            {...(item.onClick ? { type: 'button' as const, onClick: item.onClick } : {})}
            className={cn(
              'flex flex-col justify-between rounded-[14px] border bg-surface px-3.5 py-3 text-left transition-all',
              item.active
                ? 'border-brand ring-1 ring-brand/25'
                : 'border-border',
              item.onClick && 'cursor-pointer hover:border-border-strong hover:shadow-sm',
            )}
          >
            <span className="text-[12px] font-medium text-fg-muted">{item.label}</span>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <span
                className={cn(
                  'text-[22px] font-semibold tracking-tight tabular-nums leading-none',
                  METRIC_TONE[item.tone ?? 'neutral'],
                )}
              >
                {item.value}
              </span>
              {item.hint ? (
                <span className="truncate text-[11px] text-fg-subtle">{item.hint}</span>
              ) : null}
            </div>
          </Tag>
        );
      })}
    </div>
  );
}

/**
 * 统一区块容器：标题 + 右侧操作 + 内容区，视觉边界清晰。
 */
export interface SectionBlockProps {
  title: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  padded?: boolean;
  className?: string;
}

export function SectionBlock({
  title,
  description,
  badge,
  actions,
  children,
  padded = true,
  className,
}: SectionBlockProps) {
  return (
    <section
      className={cn(
        'overflow-hidden rounded-[14px] border border-border bg-surface shadow-sm',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[14.5px] font-semibold text-fg">{title}</h2>
            {badge}
          </div>
          {description ? (
            <p className="mt-0.5 text-[12px] text-fg-muted">{description}</p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:shrink-0">{actions}</div>
        ) : null}
      </div>
      <div className={padded ? 'p-4' : ''}>{children}</div>
    </section>
  );
}

/**
 * 轻量提示条（信息 / 警告 / 错误 / 成功）。
 */
export interface InlineNoticeProps {
  tone?: 'info' | 'warning' | 'danger' | 'success';
  title?: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}

const NOTICE_STYLES: Record<NonNullable<InlineNoticeProps['tone']>, string> = {
  info: 'border-brand/25 bg-brand-soft/60 text-fg',
  warning: 'border-warning/30 bg-warning-soft text-fg',
  danger: 'border-danger/30 bg-danger-soft text-fg',
  success: 'border-success/30 bg-success-soft text-fg',
};

export function InlineNotice({
  tone = 'info',
  title,
  children,
  action,
  className,
}: InlineNoticeProps) {
  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-[12px] border px-3.5 py-2.5 text-[12.5px] sm:flex-row sm:items-center sm:justify-between',
        NOTICE_STYLES[tone],
        className,
      )}
    >
      <div className="min-w-0 space-y-0.5">
        {title ? <p className="font-semibold text-fg">{title}</p> : null}
        <div className="leading-relaxed text-fg-muted">{children}</div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
