import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { EmptyState } from './ui/empty-state';
import { SkeletonRows } from './ui/skeleton';

/** 列定义（业务 agent 只用这一个接口，勿在页面里手写 <table>） */
export interface Column<T> {
  /** 唯一键 */
  key: string;
  header: ReactNode;
  /** 单元格渲染 */
  cell: (row: T, index: number) => ReactNode;
  /** 列宽，CSS 值：`120px` / `20%` */
  width?: string;
  align?: 'left' | 'center' | 'right';
  /** 加在 <td> 上的额外类 */
  className?: string;
  /** 加在 <th> 上的额外类 */
  headerClassName?: string;
  /** 响应式隐藏该列：hidden sm:table-cell 等 */
  hideBelow?: 'sm' | 'md' | 'lg';
}

export interface DataTableProps<T> {
  columns: Column<T>[];
  /** 数据源；undefined 表示尚未拿到数据（配合 loading） */
  rows: T[] | undefined;
  rowKey: (row: T, index: number) => string;
  loading?: boolean;
  /** 错误文案（后端 message），有值时展示错误态 */
  error?: string | null;
  /** 重新加载（错误态按钮） */
  onRetry?: () => void;
  emptyTitle?: string;
  emptyDescription?: string;
  /** 完全自定义空态 */
  empty?: ReactNode;
  onRowClick?: (row: T) => void;
  skeletonRows?: number;
  /** 表格下方（分页条等） */
  footer?: ReactNode;
  /** 紧凑行高 */
  dense?: boolean;
  /** 表头吸顶（容器内滚动时） */
  stickyHeader?: boolean;
  className?: string;
}

const ALIGN = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
} as const;

const HIDE: Record<NonNullable<Column<unknown>['hideBelow']>, string> = {
  sm: 'hidden sm:table-cell',
  md: 'hidden md:table-cell',
  lg: 'hidden lg:table-cell',
};

/**
 * 列表通用封装：列定义 + 加载骨架 + 空态 + 错误态。
 *
 * @example
 * const columns: Column<ActivityRow>[] = [
 *   { key: 'title', header: '活动', cell: (r) => r.title },
 *   { key: 'status', header: '状态', width: '96px', cell: (r) => <Badge>{r.status}</Badge> },
 * ];
 * <DataTable columns={columns} rows={data?.items} rowKey={(r) => r.id} loading={isLoading} />
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  error,
  onRetry,
  emptyTitle,
  emptyDescription,
  empty,
  onRowClick,
  skeletonRows = 5,
  footer,
  dense = false,
  stickyHeader = false,
  className,
}: DataTableProps<T>) {
  const cellPad = dense ? 'px-3 py-1.5' : 'px-3 py-2.5';
  const list = rows ?? [];
  const isEmpty = !loading && !error && list.length === 0;

  return (
    <Card padding="none" className={cn('overflow-hidden', className)}>
      {error ? (
        <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
          <CircleAlert className="size-5 text-danger" aria-hidden />
          <p className="text-[13px] font-medium text-fg">数据加载失败</p>
          <p className="max-w-sm text-[12px] text-fg-muted">{error}</p>
          {onRetry ? (
            <Button variant="outline" size="sm" className="mt-1" onClick={onRetry}>
              重试
            </Button>
          ) : null}
        </div>
      ) : loading && list.length === 0 ? (
        <SkeletonRows rows={skeletonRows} cols={Math.min(columns.length, 5)} />
      ) : isEmpty ? (
        <div className="px-4">
          {empty ?? <EmptyState title={emptyTitle ?? '暂无数据'} description={emptyDescription} />}
        </div>
      ) : (
        <div className={cn('overflow-x-auto', stickyHeader && 'max-h-[70vh] overflow-y-auto')}>
          <table className="w-full border-collapse text-[13px]">
            <thead className={cn('bg-surface-2', stickyHeader && 'sticky top-0 z-10')}>
              <tr>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    scope="col"
                    style={col.width ? { width: col.width } : undefined}
                    className={cn(
                      'whitespace-nowrap border-b border-border px-3 py-2 text-[12px] font-medium text-fg-muted',
                      ALIGN[col.align ?? 'left'],
                      col.hideBelow && HIDE[col.hideBelow],
                      col.headerClassName,
                    )}
                  >
                    {col.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((row, index) => (
                <tr
                  key={rowKey(row, index)}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={cn(
                    'border-b border-border last:border-b-0 transition-colors',
                    onRowClick && 'cursor-pointer hover:bg-surface-hover',
                  )}
                >
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className={cn(
                        cellPad,
                        'align-middle text-fg',
                        ALIGN[col.align ?? 'left'],
                        col.hideBelow && HIDE[col.hideBelow],
                        col.className,
                      )}
                    >
                      {col.cell(row, index)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {loading ? (
            <div className="border-t border-border px-3 py-2 text-[12px] text-fg-subtle">加载中…</div>
          ) : null}
        </div>
      )}
      {footer ? <div className="border-t border-border px-3 py-2">{footer}</div> : null}
    </Card>
  );
}
