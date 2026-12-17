import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
  /** 气泡最大宽度 */
  maxWidth?: string;
}

const SIDE_POSITION = {
  top: 'bottom-full left-1/2 -translate-x-1/2 mb-1.5',
  bottom: 'top-full left-1/2 -translate-x-1/2 mt-1.5',
  left: 'right-full top-1/2 -translate-y-1/2 mr-1.5',
  right: 'left-full top-1/2 -translate-y-1/2 ml-1.5',
} as const;

/**
 * 纯 CSS tooltip（无依赖、无 portal）。
 * 注意：父容器需可溢出（overflow-hidden 会裁掉气泡）。
 */
export function Tooltip({ content, children, side = 'top', className, maxWidth = '16rem' }: TooltipProps) {
  return (
    <span className={cn('group/tooltip relative inline-flex', className)}>
      {children}
      <span
        role="tooltip"
        className={cn(
          'pointer-events-none absolute z-50 hidden rounded-[8px] bg-fg px-2 py-1 text-[12px] font-normal leading-snug text-bg shadow-pop',
          'group-hover/tooltip:block group-focus-within/tooltip:block',
          SIDE_POSITION[side],
        )}
        style={{ maxWidth, width: 'max-content' }}
      >
        {content}
      </span>
    </span>
  );
}
