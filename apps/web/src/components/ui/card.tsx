import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** 可点击/可悬浮的卡片（用于入口卡） */
  interactive?: boolean;
  /** flush：去掉内边距，表格/列表用 */
  padding?: 'none' | 'sm' | 'md';
}

export function Card({ className, interactive, padding = 'md', ...rest }: CardProps) {
  return (
    <div
      className={cn(
        'rounded-card border border-border bg-surface shadow-card',
        padding === 'md' && 'p-4',
        padding === 'sm' && 'p-3',
        interactive &&
          'cursor-pointer transition-[border-color,box-shadow,transform] duration-150 hover:-translate-y-px hover:border-brand/35 hover:shadow-pop',
        className,
      )}
      {...rest}
    />
  );
}

export function CardHeader({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('mb-3 flex items-start justify-between gap-3', className)} {...rest}>
      {children}
    </div>
  );
}

export function CardTitle({ className, children, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3 className={cn('text-fg', className)} {...rest}>
      {children}
    </h3>
  );
}

export function CardDescription({ className, children, ...rest }: HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={cn('text-[13px] text-fg-muted', className)} {...rest}>
      {children}
    </p>
  );
}

export function CardContent({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('text-sm text-fg', className)} {...rest}>
      {children}
    </div>
  );
}

export function CardFooter({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('mt-3 flex items-center gap-2 border-t border-border pt-3', className)} {...rest}>
      {children}
    </div>
  );
}

/** 卡片内的小标题行（不需要 CardHeader 的复杂排版时用） */
export function CardSection({ title, extra, children }: { title: ReactNode; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <header className="flex items-center justify-between gap-3">
        <h3 className="text-fg">{title}</h3>
        {extra}
      </header>
      {children}
    </section>
  );
}
