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
 * 受控对话框。移动端从底部贴边展开，桌面端居中。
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
     *
     * 原来只监听 `Escape` —— 桌面上够用，**手机上完全失效**：
     * Android 壳的返回键不走键盘事件，iPad 的侧滑走 `popstate`。
     * 结果就是按返回键直接退页面、弹窗里的输入全丢。
     *
     * `caps.back.register` 把两条路统一到同一个栈上（见
     * `lib/capability/caps/back.ts` 的注释），所以这里只写一次。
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
          'relative z-10 flex max-h-[92vh] w-full flex-col animate-pop-in border border-border bg-surface shadow-pop outline-none',
          'rounded-t-card sm:rounded-card',
          SIZES[size],
          className,
        )}
      >
        {(title || dismissible) && (
          <header className="flex items-start justify-between gap-4 border-b border-border px-4 py-3">
            <div className="min-w-0">
              {title ? <h2 className="truncate text-[15px] font-semibold text-fg">{title}</h2> : null}
              {description ? <p className="mt-0.5 text-[12px] text-fg-muted">{description}</p> : null}
            </div>
            {dismissible ? (
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="-mr-1 -mt-1 rounded-[8px] p-1.5 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
                aria-label="关闭"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </header>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
        {footer ? (
          <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3">
            {footer}
          </footer>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
