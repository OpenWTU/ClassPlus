import { ChevronDown, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * 折叠卡（设计方案 §二 构件 3）。
 *
 * 替代原来「裸按钮一行」的折叠行：卡容器 + 11px 分组小标题 + 右侧摘要。
 * 摘要是关键——折叠行本身就该回答「里面大概是什么」，而不是让人点开才知道。
 */
export interface FoldCardProps {
  /** 分组小标题，例如「接下来」「历史」 */
  groupLabel?: string;
  icon: LucideIcon;
  /** 折叠行主文案，例如「其它活动」 */
  label: string;
  /** 右侧摘要，例如「12」「已到 8 · 迟到 1」 */
  summary?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children?: ReactNode;
  className?: string;
}

export function FoldCard({
  groupLabel,
  icon: Icon,
  label,
  summary,
  open,
  onOpenChange,
  children,
  className,
}: FoldCardProps) {
  return (
    <section className={className}>
      {groupLabel ? (
        <p className="px-1 pb-1.5 text-[11px] font-medium uppercase tracking-[0.08em] text-fg-subtle">
          {groupLabel}
        </p>
      ) : null}
      <div className="overflow-hidden rounded-card border border-border bg-surface shadow-card">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          className="flex h-12 w-full items-center gap-3 px-4 text-left transition-colors hover:bg-surface-hover"
        >
          <Icon className="size-4 shrink-0 text-fg-subtle" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">{label}</span>
          {summary != null ? (
            <span className="shrink-0 text-[12px] tabular-nums text-fg-subtle">{summary}</span>
          ) : null}
          <ChevronDown
            className={cn(
              'size-4 shrink-0 text-fg-subtle transition-transform duration-200',
              open && 'rotate-180',
            )}
            aria-hidden
          />
        </button>
        {open ? (
          <div className="animate-fade-in border-t border-border px-4 py-3">{children}</div>
        ) : null}
      </div>
    </section>
  );
}
