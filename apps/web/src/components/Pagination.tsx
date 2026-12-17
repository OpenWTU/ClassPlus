import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button } from './ui/button';

export interface PaginationProps {
  page: number;
  size: number;
  total: number;
  onChange: (page: number) => void;
  /** 右侧附加信息，默认 `共 N 条` */
  summary?: string;
  className?: string;
}

/**
 * 分页条，配合 `Paged<T>`（{items,total,page,size}）使用。
 * 放在 `<DataTable footer={...}>` 里。
 */
export function Pagination({ page, size, total, onChange, summary, className }: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, size)));
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-2 text-[12px] text-fg-muted', className)}>
      <span>{summary ?? `共 ${total} 条 · 第 ${page} / ${totalPages} 页`}</span>
      <div className="flex items-center gap-1">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="上一页"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
        >
          <ChevronLeft className="size-4" />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="下一页"
          disabled={page >= totalPages}
          onClick={() => onChange(page + 1)}
        >
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}
