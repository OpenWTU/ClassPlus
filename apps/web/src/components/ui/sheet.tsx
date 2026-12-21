import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { caps } from '@/lib/capability';

export type SheetSide = 'left' | 'right' | 'bottom';

const SIDES: Record<SheetSide, string> = {
  left: 'left-0 top-0 h-dvh w-[min(20rem,86vw)] animate-slide-in-left rounded-r-card',
  right: 'right-0 top-0 h-dvh w-[min(28rem,92vw)] animate-slide-in-right rounded-l-card',
  bottom: 'bottom-0 left-0 max-h-[88dvh] w-full animate-slide-in-bottom rounded-t-card',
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
 * 与 Dialog 同构：受控、portal、锁滚动、安全区适配、返回键/ESC 关闭。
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

  const isSideDrawer = side === 'left' || side === 'right';

  return createPortal(
    <div className="fixed inset-0 z-[80]">
      <div
        className="absolute inset-0 animate-fade-in bg-[var(--cp-scrim)] backdrop-blur-[1px]"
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
          'absolute z-10 flex flex-col overscroll-contain border border-border bg-surface shadow-pop outline-none',
          SIDES[side],
          className,
        )}
      >
        {side === 'bottom' ? (
          <div className="flex justify-center pt-2" aria-hidden>
            <span className="h-1 w-9 rounded-full bg-border-strong/70" />
          </div>
        ) : null}
        <header
          className="flex items-start justify-between gap-3 border-b border-border px-4 py-3"
          style={
            isSideDrawer
              ? { paddingTop: 'calc(0.75rem + var(--cp-safe-top, 0px))' }
              : undefined
          }
        >
          <div className="min-w-0">
            {title ? (
              <h2 className="line-clamp-2 text-[15px] font-semibold leading-snug text-fg">
                {title}
              </h2>
            ) : null}
            {description ? (
              <p className="mt-0.5 text-[12px] leading-relaxed text-fg-muted">{description}</p>
            ) : null}
          </div>
          {dismissible ? (
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="-mr-1.5 -mt-1 flex size-9 shrink-0 items-center justify-center rounded-[8px] text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
              aria-label="关闭"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </header>
        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4"
          style={
            footer
              ? undefined
              : { paddingBottom: 'calc(1rem + var(--cp-safe-bottom, 0px))' }
          }
        >
          {children}
        </div>
        {footer ? (
          <footer
            className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-surface px-4 py-3"
            style={{ paddingBottom: 'calc(0.75rem + var(--cp-safe-bottom, 0px))' }}
          >
            {footer}
          </footer>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
