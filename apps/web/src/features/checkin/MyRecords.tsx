import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, History, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs } from '@/components/ui/tabs';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { CHECKIN_STATUS_META, formatDateTime } from './meta';
import type { MyCheckinResponse } from './types';

/**
 * 「我的签到」完整列表（替换列表页底部那条只取最近 5 条的摘要）。
 *
 * 后端 `GET /checkin/mine` 实际支持的参数（`checkin.dto.ts` 的 `mineQuerySchema`）：
 * `limit`(1–100) / `offset` / `classCode` / `status`(`present|late|leave|absent|early`)，
 * 返回 `{ items, total, limit }`，`items` 按 `checkedAt` 倒序 —— 所以分页用 limit+offset，
 * 前端不自己切片。
 */
const PAGE_SIZE = 10;

const STATUS_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'present', label: '已到' },
  { value: 'late', label: '迟到' },
  { value: 'leave', label: '请假' },
] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number]['value'];

export interface MyRecordsProps {
  classCode: string | null;
  className?: string;
}

export function MyRecords({ classCode, className }: MyRecordsProps) {
  const [status, setStatus] = useState<StatusFilter>('all');
  /** 0 基页码；接口要的是 offset，翻页时再乘 PAGE_SIZE */
  const [page, setPage] = useState(0);

  // 换筛选条件必须回到第一页，否则会落到一个不存在的页码上看到空白
  useEffect(() => {
    setPage(0);
  }, [status, classCode]);

  const query = useQuery({
    // 键前缀与 `checkinKeys.myCheckins`（`['checkin','mine',…]`）一致，签到后的旧刷新照样命中
    queryKey: ['checkin', 'mine', classCode ?? 'all', 'page', status, page] as const,
    queryFn: () =>
      api.get<MyCheckinResponse>('/checkin/mine', {
        query: {
          classCode: classCode ?? undefined,
          limit: PAGE_SIZE,
          offset: page * PAGE_SIZE,
          status: status === 'all' ? undefined : status,
        },
      }),
    enabled: Boolean(classCode),
    // 翻页时保留上一页内容，只有列表区轻微变淡，不会整块闪白
    placeholderData: keepPreviousData,
  });

  const items = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);

  return (
    <Card padding="sm" className={className}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
          <History className="size-3.5 text-fg-muted" aria-hidden />
          我的签到
        </p>
        <span className="text-[11px] text-fg-subtle">
          共 {total} 条 · 每页 {PAGE_SIZE} 条
        </span>
      </div>

      <Tabs
        variant="pill"
        items={STATUS_FILTERS.map((item) => ({ value: item.value, label: item.label }))}
        value={status}
        onChange={(value) => setStatus(value as StatusFilter)}
        className="mb-2"
      />

      {query.isError ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <p className="text-[13px] font-medium text-fg">签到记录加载失败</p>
          <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(query.error)}</p>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="size-3.5" />}
            onClick={() => void query.refetch()}
          >
            重试
          </Button>
        </div>
      ) : query.isLoading ? (
        <ul className="divide-y divide-border">
          {Array.from({ length: 3 }).map((_, index) => (
            <li key={index} className="space-y-1.5 py-2">
              <Skeleton className="h-3.5 w-2/5" />
              <Skeleton className="h-3 w-1/4" />
            </li>
          ))}
        </ul>
      ) : items.length === 0 ? (
        <EmptyState
          size="sm"
          title={status === 'all' ? '还没有签到记录' : '这个状态下没有记录'}
          description={
            status === 'all'
              ? '活动开始后在签到页提交，记录会出现在这里。'
              : '换一个状态看看，或者切回「全部」。'
          }
        />
      ) : (
        <ul className={cn('divide-y divide-border', query.isPlaceholderData && 'opacity-60')}>
          {items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <Link
                  to="/checkin/$activityId"
                  params={{ activityId: item.activityId }}
                  className="block truncate text-[13px] text-fg transition-colors hover:text-brand"
                >
                  {item.activityTitle}
                </Link>
                <p className="text-[11px] text-fg-subtle">
                  {formatDateTime(item.checkedAt)} · {item.methodLabel}
                </p>
              </div>
              <Badge tone={CHECKIN_STATUS_META[item.status]?.tone ?? 'neutral'}>
                {item.statusLabel}
              </Badge>
            </li>
          ))}
        </ul>
      )}

      {total > PAGE_SIZE ? (
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2">
          <span className="text-[11px] text-fg-subtle tabular-nums">
            第 {safePage + 1} / {totalPages} 页
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="sm"
              className="h-9"
              leftIcon={<ChevronLeft className="size-3.5" />}
              disabled={safePage <= 0 || query.isFetching}
              onClick={() => setPage((value) => Math.max(0, value - 1))}
            >
              上一页
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-9"
              rightIcon={<ChevronRight className="size-3.5" />}
              disabled={safePage >= totalPages - 1 || query.isFetching}
              onClick={() => setPage((value) => Math.min(totalPages - 1, value + 1))}
            >
              下一页
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}