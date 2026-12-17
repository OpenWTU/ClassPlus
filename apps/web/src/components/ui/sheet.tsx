import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { caps } from '@/lib/capability';

export type SheetSide = 'left' | 'right' | 'bottom';

const SIDES: Record<SheetSide, string> = {
  left: 'left-0 top-0 h-full w-[min(20rem,86vw)] animate-slide-in-left rounded-r-card',
  right: 'right-0 top-0 h-full w-[min(24rem,90vw)] animate-slide-in-right rounded-l-card',
  bottom: 'bottom-0 left-0 max-h-[86vh] w-full animate-slide-in-bottom rounded-t-card',
};

export interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: SheetSide;
  title?: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  dismissible?: boolean;
  className?: string;
}

/**
 * 侧滑面板（移动端抽屉 / 桌面端右侧详情面板）。
 * 与 Dialog 同构：受控、portal、锁滚动、ESC 关闭。
 */
export function Sheet({
  open,
  onOpenChange,
  side = 'right',
  title,
  description,
  children,
  footer,
  dismissible = true,
  className,
}: SheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  // 同 dialog.tsx：effect 只依赖 open，避免内联回调变化触发 releaseSentinel → history.back()
  const onOpenChangeRef = useRef(onOpenChange);
  const dismissibleRef = useRef(dismissible);
  onOpenChangeRef.current = onOpenChange;
  dismissibleRef.current = dismissible;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissibleRef.current) onOpenChangeRef.current(false);
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => panelRef.current?.focus(), 0);

    // 返回键 / 侧滑后退优先关抽屉。理由同 dialog.tsx 里的注释。
    const unregisterBack = caps.back.register(() => {
      if (dismissibleRef.current) onOpenChangeRef.current(false);
    });

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      window.clearTimeout(timer);
      unregisterBack();
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-[80]">
      <div
        className="absolute inset-0 animate-fade-in bg-[var(--cp-scrim)]"
        onClick={() => dismissible && onOpenChange(false)}
        aria-hidden
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        tabIndex={-1}
        className={cn(
          'absolute z-10 flex flex-col border border-border bg-surface shadow-pop outline-none',
          SIDES[side],
          className,
        )}
      >
        <header className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            {title ? <h2 className="truncate text-[15px] font-semibold text-fg">{title}</h2> : null}
            {description ? <p className="mt-0.5 text-[12px] text-fg-muted">{description}</p> : null}
          </div>
          {dismissible ? (
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="-mr-1 rounded-[8px] p-1.5 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
              aria-label="关闭"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
        {footer ? (
          <footer className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
            {footer}
          </footer>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
