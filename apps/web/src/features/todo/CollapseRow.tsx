import { ChevronDown } from 'lucide-react';
import { useId } from 'react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface CollapseRowProps {
  label: string;
  /** 条数；未知（还没请求）就不传，避免显示一个假的 0 */
  count?: number;
  icon?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}

/**
 * 折叠行：一行 44px 的标题 + 条数 + chevron，收起时**不挂载**子树
 * （React 条件渲染，不是 CSS 隐藏），展开才付出渲染代价。
 *
 * 首屏只留「现在要处理什么」，以后到期 / 已完成的整块列表都收在这里。
 */
export function CollapseRow({ label, count, icon, open, onToggle, children }: CollapseRowProps) {
  const panelId = useId();

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
        className={cn(
          'flex min-h-11 w-full items-center gap-2 rounded-[10px] px-1 text-left transition-colors',
          'hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/45',
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-fg-muted">
          {icon}
          <span className="truncate">{label}</span>
          {typeof count === 'number' ? (
            <span className="shrink-0 tabular-nums text-[12px] text-fg-subtle">{count}</span>
          ) : null}
        </span>
        <ChevronDown
          className={cn(
            'ml-auto size-4 shrink-0 text-fg-subtle transition-transform duration-150',
            open && 'rotate-180',
          )}
          aria-hidden
        />
      </button>

      {open ? (
        <div id={panelId} className="mt-2 animate-fade-in">
          {children}
        </div>
      ) : null}
    </div>
  );
}
