import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface DropdownProps {
  /** 触发器渲染函数，拿到 open/toggle */
  trigger: (state: { open: boolean; toggle: () => void }) => ReactNode;
  children: ReactNode | ((state: { close: () => void }) => ReactNode);
  align?: 'left' | 'right';
  /** 面板宽度类，默认 w-56 */
  widthClass?: string;
  className?: string;
}

/**
 * 轻量下拉（无依赖）：点击外部 / ESC 关闭。
 * 用于工作区切换、用户菜单等。
 */
export function Dropdown({
  trigger,
  children,
  align = 'right',
  widthClass = 'w-56',
  className,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  /**
   * 面板的视口钳制（2026-12-09）。
   *
   * 面板是 `absolute` 挂在触发器上的：`align="right"` 用 `right-0`，
   * 意思是"面板右边缘对齐触发器右边缘"。只要触发器本身靠近屏幕左边，
   * 面板就会整体跑到屏幕外 —— 活动详情页在 320px 上「更多」落到第二行最左，
   * 面板实测 left=-126，整块看不见。
   *
   * 这里打开后量一次真实位置，超出视口就挪回来；向下超出就翻到触发器上方。
   * 用直接写 style 而不是 setState：避免"先画到错的位置再跳回来"的一帧闪动。
   *
   * 为什么掰 `left/right` 而不是 `transform`：
   * 面板带着 `animate-pop-in`，而它是 `animation-fill-mode: both` ——
   * 动画结束后**终帧的 transform 会一直生效**，把内联 `translateX` 完全盖住。
   * 实测写上去的 `translateX(132px)` 在 style 里明明有，`getBoundingClientRect()`
   * 却纹丝不动。定位属性不在动画里，才改得动。
   */
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;

    // 先复位（回到 align 类给的位置），避免上一次的位移累积
    panel.style.left = '';
    panel.style.right = '';
    panel.style.top = '';
    panel.style.bottom = '';

    const rect = panel.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const margin = 8;

    let dx = 0;
    if (rect.right > vw - margin) dx -= rect.right - (vw - margin);
    if (rect.left + dx < margin) dx += margin - (rect.left + dx);
    if (dx !== 0) {
      // align=right 时面板的右边缘贴着触发器，往右挪 = right 取负值
      if (align === 'right') panel.style.right = `${-dx}px`;
      else panel.style.left = `${dx}px`;
    }

    // 下方放不下、上方放得下 → 翻到上面（贴底的话展开会被截在屏幕外）
    if (rect.bottom > vh - margin && rect.top > rect.height + margin) {
      panel.style.top = 'auto';
      panel.style.bottom = 'calc(100% + 6px)';
    }
  }, [open, align]);

  const close = () => setOpen(false);

  return (
    <div ref={ref} className={cn('relative', className)}>
      {trigger({ open, toggle: () => setOpen((v) => !v) })}
      {open ? (
        <div
          ref={panelRef}
          role="menu"
          className={cn(
            'absolute top-[calc(100%+6px)] z-50 animate-pop-in overflow-hidden rounded-card border border-border bg-surface p-1 shadow-pop',
            align === 'right' ? 'right-0' : 'left-0',
            widthClass,
          )}
        >
          {typeof children === 'function' ? children({ close }) : children}
        </div>
      ) : null}
    </div>
  );
}

export interface DropdownItemProps {
  children: ReactNode;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  trailing?: ReactNode;
  /** 额外样式。用于 `sm:hidden` 这类「只在窄屏出现的菜单项」 */
  className?: string;
}

export function DropdownItem({
  children,
  onClick,
  active,
  disabled,
  icon,
  trailing,
  className,
}: DropdownItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left text-[13px] transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-50',
        active ? 'bg-brand-soft text-brand' : 'text-fg hover:bg-surface-hover',
        className,
      )}
    >
      {icon ? <span className="shrink-0 text-fg-subtle">{icon}</span> : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trailing}
    </button>
  );
}

export function DropdownDivider() {
  return <div className="my-1 h-px bg-border" />;
}

export function DropdownLabel({ children }: { children: ReactNode }) {
  return <div className="px-2 py-1 text-[11px] font-medium tracking-wide text-fg-subtle">{children}</div>;
}
