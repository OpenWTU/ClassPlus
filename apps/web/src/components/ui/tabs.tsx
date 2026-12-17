import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface TabItem {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  items: TabItem[];
  /** 受控值；不传则组件内部维护 */
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  variant?: 'underline' | 'pill';
  /** 平分宽度 */
  full?: boolean;
  className?: string;
}

export function Tabs({
  items,
  value,
  defaultValue,
  onChange,
  variant = 'underline',
  full = false,
  className,
}: TabsProps) {
  const fallbackId = useId();
  const [inner, setInner] = useState(defaultValue ?? items[0]?.value ?? '');
  const current = value ?? inner;

  const select = (next: string) => {
    if (value === undefined) setInner(next);
    onChange?.(next);
  };

  return (
    <div
      role="tablist"
      className={cn(
        'flex items-center gap-1',
        variant === 'underline' && 'border-b border-border',
        variant === 'pill' && 'rounded-[10px] bg-surface-2 p-1',
        full && 'w-full',
        className,
      )}
    >
      {items.map((item) => {
        const active = item.value === current;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            id={`${fallbackId}-${item.value}`}
            aria-selected={active}
            disabled={item.disabled}
            onClick={() => select(item.value)}
            className={cn(
              'relative inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-medium transition-colors duration-150',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
              'disabled:cursor-not-allowed disabled:opacity-50',
              full && 'flex-1',
              variant === 'underline' && [
                'px-3 py-2 text-[13px]',
                active ? 'text-brand' : 'text-fg-muted hover:text-fg',
                active && 'after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-brand',
              ],
              variant === 'pill' && [
                'rounded-[8px] px-3 py-1.5 text-[13px]',
                active ? 'bg-surface text-fg shadow-card' : 'text-fg-muted hover:text-fg',
              ],
            )}
          >
            {item.icon}
            {item.label}
            {item.badge}
          </button>
        );
      })}
    </div>
  );
}
