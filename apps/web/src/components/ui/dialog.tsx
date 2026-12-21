import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { caps } from '@/lib/capability';

const SIZES = {
  sm: 'sm:max-w-sm',
  md: 'sm:max-w-lg',
  lg: 'sm:max-w-2xl',
  xl: 'sm:max-w-4xl',
} as const;

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** 底部操作区（按钮放这里） */
  footer?: ReactNode;
  size?: keyof typeof SIZES;
  /** false 时点击遮罩/ESC 不关闭（例如提交中） */
  dismissible?: boolean;
  className?: string;
}

/**
 * 受控对话框。移动端从底部贴边展开（含手势条安全区），桌面端居中。
 * 用法：`<Dialog open={open} onOpenChange={setOpen} title="..." footer={<Button/>}>...</Dialog>`
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
  dismissible = true,
  className,
}: DialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  /**
   * 回调与 dismissible 用 ref 读取，effect 只依赖 open。
   * 否则父组件每次重渲染传入新的内联 onOpenChange（或提交中 dismissible 翻转）都会
   * 触发 cleanup → releaseSentinel() → history.back()，输入时整页被带回上一页。
   */
  const onOpenChangeRef = useRef(onOpenChange);
  const dismissibleRef = useRef(dismissible);
  onOpenChangeRef.current = onOpenChange;
  dismissibleRef.current = dismissible;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismissibleRef.current) {
        event.stopPropagation();
        onOpenChangeRef.current(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => panelRef.current?.focus(), 0);

    /**
     * 返回键 / 侧滑后退优先关弹窗（`W-A-70` / `W-A-71`）。
     * `caps.back.register` 把 Android 返回键与 iPad 侧滑统一到同一个栈上。
     */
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
    <div className="fixed inset-0 z-[80] flex items-end justify-center sm:items-center sm:p-4">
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
          'relative z-10 flex max-h-[92dvh] w-full flex-col overscroll-contain animate-pop-in border border-border bg-surface shadow-pop outline-none',
          'rounded-t-card sm:rounded-card',
          SIZES[size],
          className,
        )}
      >
        {/* 移动端底部抽屉把手视觉提示 */}
        <div className="flex justify-center pt-2 sm:hidden" aria-hidden>
          <span className="h-1 w-9 rounded-full bg-border-strong/70" />
        </div>
        {(title || dismissible) && (
          <header className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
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
        )}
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
            className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-surface px-4 py-3 sm:rounded-b-card"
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
