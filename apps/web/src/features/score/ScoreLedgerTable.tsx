import { Ban } from 'lucide-react';
import { DataTable, type Column } from '@/components/DataTable';
import { Pagination } from '@/components/Pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import {
  categoryLabel,
  formatDateTime,
  formatDelta,
  type ScoreEntry,
  type ScoreLedgerResponse,
} from './types';

export interface ScoreLedgerTableProps {
  data: ScoreLedgerResponse | undefined;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  page: number;
  size: number;
  onPageChange: (page: number) => void;
  /** 只有班长（class_admin）能作废分录 */
  canVoid?: boolean;
  onVoid?: (entry: ScoreEntry) => void;
  /** 正在作废的那条 id */
  voidingId?: string | null;
  /** 学号→姓名；班委看全班流水时显示每条分录属于谁 */
  personNames?: ReadonlyMap<string, string>;
}

/** 作废行统一置灰 + 删除线（表格与移动卡片共用） */
const VOIDED_CLASS = 'text-fg-subtle line-through decoration-danger/60';

/**
 * 我的积分明细。
 *
 * 数据来自 `GET /score/ledger?sno=<我>`：这是唯一会返回 **作废行** 的接口
 * （`/score/me` 在 SQL 层就过滤掉了 voidedBy IS NOT NULL）。
 */
export function ScoreLedgerTable({
  data,
  loading,
  error,
  onRetry,
  page,
  size,
  onPageChange,
  canVoid = false,
  onVoid,
  voidingId,
  personNames,
}: ScoreLedgerTableProps) {
  const items = data?.items;
  const classWide = data?.scope === 'class';
  const personLabel = (sno: string) => personNames?.get(sno) ?? sno;

  const columns: Column<ScoreEntry>[] = [
    {
      key: 'time',
      header: '时间',
      width: '116px',
      cell: (row) => (
        <span className={cn('whitespace-nowrap tabular-nums', row.voided ? VOIDED_CLASS : 'text-fg-muted')}>
          {formatDateTime(row.createdAt)}
        </span>
      ),
    },
    {
      key: 'reason',
      header: '事由',
      cell: (row) => (
        <div className="min-w-0">
          <p className={cn('break-words', row.voided && VOIDED_CLASS)}>{row.reason}</p>
          <p className="mt-0.5 text-[11px] text-fg-subtle">
            {classWide ? `${personLabel(row.personSno)} · ` : ''}
            {categoryLabel(row.category)}
            {row.createdBy ? ` · ${row.createdBy}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'delta',
      header: '分值',
      width: '76px',
      align: 'right',
      cell: (row) => (
        <span
          className={cn(
            'font-semibold tabular-nums',
            row.voided ? VOIDED_CLASS : row.delta >= 0 ? 'text-success' : 'text-danger',
          )}
        >
          {formatDelta(row.delta)}
        </span>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: '84px',
      align: 'center',
      cell: (row) =>
        row.voided ? (
          <Badge tone="danger">已作废</Badge>
        ) : (
          <Badge tone="success" dot>
            有效
          </Badge>
        ),
    },
  ];

  if (canVoid) {
    columns.push({
      key: 'actions',
      header: '操作',
      width: '72px',
      align: 'right',
      cell: (row) =>
        row.voided ? (
          <span className="text-[12px] text-fg-subtle">—</span>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="text-danger hover:bg-danger-soft"
            loading={voidingId === row.id}
            onClick={() => onVoid?.(row)}
          >
            <Ban className="size-3.5" aria-hidden />
            作废
          </Button>
        ),
    });
  }

  return (
    <>
      {/* ≥768px：标准表格 */}
      <div className="hidden md:block">
        <DataTable
          columns={columns}
          rows={items}
          rowKey={(row) => row.id}
          loading={loading}
          error={error}
          onRetry={onRetry}
          emptyTitle="还没有积分明细"
          emptyDescription="活动结算、或被手工录分之后，分录会逐条出现在这里。"
          footer={
            data ? (
              <Pagination page={page} size={size} total={data.total} onChange={onPageChange} />
            ) : null
          }
        />
      </div>

      {/* <768px：同一批数据转成卡片 */}
      <div className="space-y-2 md:hidden">
        {error ? (
          <div className="rounded-card border border-border bg-surface p-4 text-center">
            <p className="text-[13px] font-medium text-fg">数据加载失败</p>
            <p className="mt-1 text-[12px] text-fg-muted">{error}</p>
            {onRetry ? (
              <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
                重试
              </Button>
            ) : null}
          </div>
        ) : loading && !items?.length ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-card bg-surface-2" />
            ))}
          </div>
        ) : !items?.length ? (
          <div className="rounded-card border border-border bg-surface p-6 text-center">
            <p className="text-[13px] font-medium text-fg">还没有积分明细</p>
            <p className="mt-1 text-[12px] text-fg-subtle">活动结算或手工录分后会出现在这里。</p>
          </div>
        ) : (
          items.map((row) => (
            <div key={row.id} className="rounded-card border border-border bg-surface p-3 shadow-card">
              <div className="flex items-start justify-between gap-2">
                <p className={cn('min-w-0 break-words text-[13px] font-medium text-fg', row.voided && VOIDED_CLASS)}>
                  {row.reason}
                </p>
                <span
                  className={cn(
                    'shrink-0 font-semibold tabular-nums',
                    row.voided ? VOIDED_CLASS : row.delta >= 0 ? 'text-success' : 'text-danger',
                  )}
                >
                  {formatDelta(row.delta)}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-fg-subtle">
                {classWide ? (
                  <>
                    <span>{personLabel(row.personSno)}</span>
                    <span>·</span>
                  </>
                ) : null}
                <span className="tabular-nums">{formatDateTime(row.createdAt)}</span>
                <span>·</span>
                <span>{categoryLabel(row.category)}</span>
                {row.voided ? <Badge tone="danger">已作废</Badge> : null}
                {canVoid && !row.voided ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ml-auto h-9 text-danger hover:bg-danger-soft"
                    loading={voidingId === row.id}
                    onClick={() => onVoid?.(row)}
                  >
                    <Ban className="size-3.5" aria-hidden />
                    作废
                  </Button>
                ) : null}
              </div>
            </div>
          ))
        )}
        {data && data.total > 0 ? (
          <div className="rounded-card border border-border bg-surface px-3 py-2">
            <Pagination page={page} size={size} total={data.total} onChange={onPageChange} />
          </div>
        ) : null}
      </div>
    </>
  );
}
