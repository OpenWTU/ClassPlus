import { Crown, Trophy } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
/** 排行榜每页人数：超过就分页 */
const RANK_PAGE_SIZE = 10;

import { useState } from 'react';
import { Pagination } from '@/components/Pagination';
import { cn } from '@/lib/cn';

export interface RankRow {
  rank: number;
  sno: string;
  name: string;
  total: number;
}

export interface ClassRankingProps {
  rows: RankRow[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** 高亮我自己的那一行 */
  mySno?: string | null;
  /**
   * 榜单被服务端裁过（同学视角只给「自己 + 前面 4 名」）。
   * 不是「不可见」—— 同学能看到自己和前面的同学，只是看不到全班。
   */
  truncated?: boolean;
  myRank?: number | null;
  ranked?: number;
  className?: string;
}

const MEDAL: Record<number, string> = {
  1: 'bg-warning-soft text-warning',
  2: 'bg-surface-2 text-fg-muted',
  3: 'bg-warning-soft/70 text-warning',
};

/**
 * 班级排行榜 Top 10。
 *
 * 后端没有「班级排行」接口（`/score/me` 只给本人名次），这里按
 * `GET /score/ledger`（班委视角 scope=class）逐页聚合 personSno 的有效分录，
 * 姓名从 `GET /identity/persons` 映射。学生视角 ledger 只返回自己，故显示锁定提示。
 */
export function ClassRanking({
  rows,
  loading = false,
  error,
  onRetry,
  mySno,
  truncated = false,
  myRank,
  ranked,
  className,
}: ClassRankingProps) {
  /**
   * 全班榜可能几十人，一次铺满整屏找不到自己。
   * 每页 10 人；学生视角本来只有 5 行，不会触发分页。
   */
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(rows.length / RANK_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedRows = rows.slice((safePage - 1) * RANK_PAGE_SIZE, safePage * RANK_PAGE_SIZE);
  /**
   * 同学视角由后端裁剪：自己在窗口内时给的是「前 N 名」，不在时才是
   * 「你 + 前面 4 名」；没有任何有效分录的人（myRank=null）只看得到前 N 名，
   * 并不包含「你」。文案必须按实际窗口区分，不能一律写成「你与前 4 名」。
   */
  const isTopWindow = myRank != null && myRank <= rows.length;

  return (
    <Card className={cn('flex h-full flex-col', className)}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-fg">
            <Trophy className="size-4 text-fg-subtle" aria-hidden />
            班级排行榜
          </h3>
          <p className="mt-0.5 text-[12px] text-fg-muted">
            {ranked && ranked > 0 ? `共 ${ranked} 人参与排名` : '按有效分录总分排序'}
          </p>
        </div>
        <Badge tone="outline">
          {truncated ? (myRank == null || isTopWindow ? `前 ${rows.length} 名` : '你与前 4 名') : '全班'}
        </Badge>
      </div>

      {error ? (
        <div className="rounded-[10px] bg-danger-soft px-3 py-2 text-[12px] text-danger">
          {error}
          {onRetry ? (
            <Button variant="link" size="sm" className="ml-1 text-danger" onClick={onRetry}>
              重试
            </Button>
          ) : null}
        </div>
      ) : loading && rows.length === 0 ? (
        <div className="space-y-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <EmptyState size="sm" title="还没有排名数据" description="班级里还没有任何有效积分分录。" />
      ) : (
        <ol className="space-y-1">
          {pagedRows.map((row) => {
            const mine = Boolean(mySno && row.sno === mySno);
            return (
              <li
                key={row.sno}
                className={cn(
                  'flex items-center gap-2.5 rounded-[10px] px-2 py-1.5 transition-colors',
                  mine ? 'bg-brand-soft' : 'hover:bg-surface-hover',
                )}
              >
                <span
                  className={cn(
                    'flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums',
                    MEDAL[row.rank] ?? 'bg-surface-2 text-fg-subtle',
                  )}
                  aria-label={`第 ${row.rank} 名`}
                >
                  {row.rank === 1 ? <Crown className="size-3.5" aria-hidden /> : row.rank}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className={cn('truncate text-[13px] font-medium', mine ? 'text-brand' : 'text-fg')}>
                      {row.name}
                    </span>
                    {mine ? <Badge tone="brand">我</Badge> : null}
                  </span>
                  <span className="block truncate font-mono text-[11px] text-fg-subtle">{row.sno}</span>
                </span>
                <span className="shrink-0 text-[13px] font-semibold tabular-nums text-fg">{row.total}</span>
                <span className="shrink-0 text-[11px] text-fg-subtle">分</span>
              </li>
            );
          })}
          {truncated ? (
            <li className="px-2 pt-1 text-[11px] leading-relaxed text-fg-subtle">
              {myRank == null
                ? `只显示前 ${rows.length} 名；你还没有有效积分记录。`
                : isTopWindow
                  ? `只显示前 ${rows.length} 名（你第 ${myRank} 名）。`
                  : `只显示你和排在你前面的 4 位同学（你第 ${myRank} 名）。`}
              全班完整榜单需要班委权限。
            </li>
          ) : null}
        </ol>
      )}

      {rows.length > RANK_PAGE_SIZE ? (
        <Pagination
          page={safePage}
          size={RANK_PAGE_SIZE}
          total={rows.length}
          onChange={setPage}
        />
      ) : null}
    </Card>
  );
}
