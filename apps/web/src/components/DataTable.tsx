import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { EmptyState } from './ui/empty-state';
import { SkeletonRows } from './ui/skeleton';

/** 列定义（业务页面共用此接口，多端自动适配桌面表格与移动端卡片） */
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
  /** 响应式隐藏该列（桌面表格视图生效）：hidden sm:table-cell 等 */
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
  /** 自定义移动端（<768px）单条卡片渲染；不传时自动按列定义生成无横向滚动的堆叠卡片 */
  mobileCard?: (row: T, index: number) => ReactNode;
  /** 强制在移动端也使用横向滚动表格（默认 false，移动端自动切卡片） */
  forceTable?: boolean;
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
 * 多端响应式数据列表：
 * - 桌面 / 平板（≥768px）：标准表头表格（支持吸顶、列对齐与行点击）
 * - 手机（<768px）：自动切换为无横向滚动的堆叠卡片，完整保留全部字段与操作按钮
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
  mobileCard,
  forceTable = false,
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
        <>
          {/* 移动端自动卡片列表（<768px，告别横向拖拽表格） */}
          {!forceTable ? (
            <div className="divide-y divide-border md:hidden">
              {list.map((row, index) => {
                const key = rowKey(row, index);
                if (mobileCard) {
                  return (
                    <div
                      key={key}
                      onClick={onRowClick ? () => onRowClick(row) : undefined}
                      className={cn(
                        'p-3 transition-colors',
                        onRowClick && 'cursor-pointer active:bg-surface-hover',
                      )}
                    >
                      {mobileCard(row, index)}
                    </div>
                  );
                }

                const [primaryCol, ...restCols] = columns;
                return (
                  <div
                    key={key}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    className={cn(
                      'space-y-2 p-3 text-[13px] transition-colors',
                      onRowClick && 'cursor-pointer active:bg-surface-hover',
                    )}
                  >
                    {primaryCol ? (
                      <div className="font-medium text-fg">{primaryCol.cell(row, index)}</div>
                    ) : null}
                    {restCols.length > 0 ? (
                      <dl className="space-y-1.5">
                        {restCols.map((col) => {
                          const content = col.cell(row, index);
                          if (content === null || content === undefined || content === '') return null;
                          const hasHeader =
                            col.header !== null &&
                            col.header !== undefined &&
                            !(typeof col.header === 'string' && col.header.trim() === '');
                          return (
                            <div
                              key={col.key}
                              className="flex items-start justify-between gap-3 text-[12px]"
                            >
                              {hasHeader ? (
                                <dt className="shrink-0 pt-0.5 text-fg-subtle">{col.header}</dt>
                              ) : null}
                              <dd
                                className={cn(
                                  'min-w-0 flex-1 text-fg',
                                  hasHeader ? 'text-right' : 'text-left',
                                )}
                              >
                                {content}
                              </dd>
                            </div>
                          );
                        })}
                      </dl>
                    ) : null}
                  </div>
                );
              })}
              {loading ? (
                <div className="px-3 py-2 text-[12px] text-fg-subtle">加载中…</div>
              ) : null}
            </div>
          ) : null}

          {/* 桌面 / 平板标准表格（≥768px，或 forceTable=true） */}
          <div
            className={cn(
              'overflow-x-auto',
              !forceTable && 'hidden md:block',
              stickyHeader && 'max-h-[70vh] overflow-y-auto',
            )}
          >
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
        </>
      )}
      {footer ? <div className="border-t border-border px-3 py-2">{footer}</div> : null}
    </Card>
  );
}
