import type { ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/cn';

export interface TodoSectionProps {
  title: string;
  count: number;
  tone?: 'danger' | 'warning' | 'neutral';
  children: ReactNode;
}

const DOT: Record<NonNullable<TodoSectionProps['tone']>, string> = {
  danger: 'bg-danger',
  warning: 'bg-warning',
  neutral: 'bg-fg-subtle',
};

/**
 * 待办分区：「已逾期」「今天到期」各自一块 Card + 行列表。
 * 标题行只给一个 6px 圆点区分紧迫度，颜色全走 token（暗色自动成立）。
 */
export function TodoSection({ title, count, tone = 'neutral', children }: TodoSectionProps) {
  return (
    <section className="space-y-2">
      <header className="flex items-baseline justify-between gap-2 px-0.5">
        <h2 className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
          <span className={cn('size-1.5 rounded-full', DOT[tone])} aria-hidden />
          {title}
        </h2>
        <span className="text-[12px] tabular-nums text-fg-subtle">{count}</span>
      </header>
      <Card padding="none" className="overflow-hidden">
        <ul className="divide-y divide-border">{children}</ul>
      </Card>
    </section>
  );
}
