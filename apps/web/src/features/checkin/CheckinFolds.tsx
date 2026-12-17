/**
 * 极简签到页的两个折叠区（默认收起，只由手势或 URL `?all=1` 触发展开）。
 *
 * - 「其它活动」：展开后才挂载搜索框 + 筛选 pill + 活动卡网格（React 条件渲染，不是 CSS 隐藏）；
 * - 「我的签到记录」：一行摘要 + 展开后的完整 MyRecords（20/页 + 状态 tab）。
 *
 * 数据在折叠前就已经在 React Query 缓存里，所以展开没有二次加载、也没有骨架闪烁。
 */

import { useQuery } from '@tanstack/react-query';
import type { LucideIcon } from 'lucide-react';
import { CalendarDays, ChevronDown, History, RefreshCw, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { FoldCard as FoldCardRow } from './FoldCard';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs } from '@/components/ui/tabs';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { ActivityCard } from './ActivityCard';
import { MyRecords } from './MyRecords';
import { checkinApi } from './api';
import { checkinKeys } from './keys';
import { ACTIVITY_FILTERS, derivePhase, formatDateTime } from './meta';
import type { ActivityFilter } from './meta';
import type { ActivityRow, CheckinPhase } from './types';

/* -------------------------------------------------------------------------- */
/* 折叠行                                                                      */
/* -------------------------------------------------------------------------- */

export interface FoldRowProps {
  label: string;
  /** 右侧摘要：折叠行自身回答「里面大概是什么」 */
  summary?: ReactNode;
  /** 左侧图标 */
  icon?: LucideIcon;
  open: boolean;
  onToggle: () => void;
  /** 展开后的内容（渲染在卡内分隔线下方） */
  children?: ReactNode;
  className?: string;
}

/**
 * 折叠行（设计方案 构件 3 的 FoldCard 视觉）。
 *
 * 与旧版的差别：从「裸按钮一行」改成**卡容器**——
 * 折叠区与状态卡同属一张卡系，视觉才不断层；`icon` / `summary` 让折叠行
 * 自己回答「里面大概是什么」，不用点开才知道。
 */
export function FoldRow({ label, summary, icon: Icon, open, onToggle, children, className }: FoldRowProps) {
  return (
    <div className={cn('overflow-hidden rounded-card border border-border bg-surface shadow-card', className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(
          'flex h-12 w-full items-center gap-3 px-4 text-left',
          'transition-colors duration-150 hover:bg-surface-hover',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
        )}
      >
        {Icon ? <Icon className="size-4 shrink-0 text-fg-subtle" aria-hidden /> : null}
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">{label}</span>
        {summary != null ? (
          <span className="shrink-0 text-[12px] tabular-nums text-fg-subtle">{summary}</span>
        ) : null}
        <ChevronDown
          className={cn('size-4 shrink-0 text-fg-subtle transition-transform duration-200', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      {open ? <div className="animate-fade-in border-t border-border px-4 py-3">{children}</div> : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 其它活动                                                                    */
/* -------------------------------------------------------------------------- */

const SEARCH_DEBOUNCE_MS = 300;

export interface OtherActivitiesFoldProps {
  classCode: string | null;
  /** 收起态文案，默认「其它活动 · N 个」 */
  label?: string;
  /** 受控展开（`?all=1` 用）；不传则内部维护 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
}

type ActivityWithPhase = ActivityRow & { phase?: CheckinPhase };

/** 优先用服务端 `phase`，旧后端缺失时本地兜底（与列表页同一套口径） */
function phaseOf(activity: ActivityWithPhase, now: number): CheckinPhase {
  return activity.phase ?? derivePhase(activity, now);
}

export function OtherActivitiesFold({
  classCode,
  label,
  open: openProp,
  onOpenChange,
  defaultOpen = false,
}: OtherActivitiesFoldProps) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const open = openProp ?? innerOpen;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setInnerOpen(next);
    onOpenChange?.(next);
  };

  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    const next = searchInput.trim();
    if (next === searchTerm) return;
    const timer = window.setTimeout(() => setSearchTerm(next), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, searchTerm]);

  const listKey = useMemo(
    () => [...checkinKeys.list(classCode, filter === 'all' ? undefined : filter), searchTerm] as const,
    [classCode, filter, searchTerm],
  );

  /**
   * 折叠着也把数据取回来：展开时应当是「已经在那儿」而不是「转圈」。
   * 键与班委视图完全一致，两边共享同一份缓存。
   */
  const query = useQuery({
    queryKey: listKey,
    queryFn: () =>
      checkinApi.listActivities({
        classCode: classCode ?? undefined,
        status: filter === 'all' ? undefined : filter,
        q: searchTerm || undefined,
        size: 100,
      }),
    enabled: Boolean(classCode),
  });

  /** `?? []` 每次渲染都会造新数组；包一层 useMemo，下游 useMemo 才会真正生效 */
  const activities = useMemo(() => query.data?.items ?? [], [query.data]);
  const total = query.data?.total ?? activities.length;
  const searching = searchTerm.length > 0;

  /** 「在签到中」的条数（收起态文案用） */
  const activeCount = useMemo(() => {
    const now = Date.now();
    return activities.filter((activity) => {
      // 与「可以打卡」分组同一口径：草稿/暂停/已结束不算正在签到
      if (activity.status !== 'open') return false;
      const phase = phaseOf(activity as ActivityWithPhase, now);
      return phase === 'checkin' || phase === 'late' || phase === 'checkout';
    }).length;
  }, [activities]);

  const collapsedLabel = label ?? '其它活动';

  return (
    <section className="space-y-2">
      <FoldCardRow
        icon={CalendarDays}
        label={collapsedLabel}
        summary={`${total}`}
        open={open}
        onOpenChange={setOpen}
      >
        <div className="space-y-3">
          <Input
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              setSearchTerm(searchInput.trim());
            }}
            placeholder="搜索活动标题或编码…"
            aria-label="搜索活动"
            leftSlot={<Search className="size-4" aria-hidden />}
          />

          <Tabs
            variant="pill"
            items={ACTIVITY_FILTERS.map((entry) => ({ value: entry.value, label: entry.label }))}
            value={filter}
            onChange={(value) => setFilter(value as ActivityFilter)}
          />

          {!classCode ? (
            <Card>
              <EmptyState title="还没有选择班级" description="在右上角切换到一个班级工作区后，就能看到该班的活动。" />
            </Card>
          ) : query.isError ? (
            <Card className="flex flex-col items-center gap-2 py-8 text-center">
              <p className="text-[13px] font-medium text-fg">活动加载失败</p>
              <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(query.error)}</p>
              <Button
                variant="outline"
                size="sm"
                leftIcon={<RefreshCw className="size-3.5" />}
                onClick={() => void query.refetch()}
              >
                重试
              </Button>
            </Card>
          ) : query.isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {Array.from({ length: 3 }).map((_, index) => (
                <Card key={index} className="space-y-3">
                  <Skeleton className="h-4 w-3/5" />
                  <Skeleton className="h-3 w-2/5" />
                </Card>
              ))}
            </div>
          ) : activities.length === 0 ? (
            <Card>
              <EmptyState
                size="sm"
                title={searching ? `没有匹配「${searchTerm}」的活动` : '这里没有活动'}
                description={searching ? '换个关键词，或清空搜索框看全部。' : undefined}
                action={
                  searching ? (
                    <Button variant="outline" size="sm" onClick={() => setSearchInput('')}>
                      清空搜索
                    </Button>
                  ) : null
                }
              />
            </Card>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {activities.map((activity) => (
                <ActivityCard
                  key={activity.id}
                  activity={activity}
                  // 出勤率与学生无关：折叠区里不画进度条
                  showProgress={false}
                />
              ))}
            </div>
          )}

          {activeCount > 0 ? (
            <p className="px-1 text-[11px] text-fg-subtle">其中 {activeCount} 个正在签到中</p>
          ) : null}
        </div>
      </FoldCardRow>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 我的签到记录                                                                */
/* -------------------------------------------------------------------------- */

export interface MyRecordsFoldProps {
  classCode: string | null;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function MyRecordsFold({
  classCode,
  defaultOpen = false,
  open: openProp,
  onOpenChange,
}: MyRecordsFoldProps) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen);
  const open = openProp ?? innerOpen;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setInnerOpen(next);
    onOpenChange?.(next);
  };

  /** 收起态也要能写「最近 12-01 08:12 已到」→ 只取 1 条（键前缀与全量列表一致，一起失效） */
  const latest = useQuery({
    queryKey: checkinKeys.myCheckinsLatest(classCode),
    queryFn: () => checkinApi.myCheckins({ classCode: classCode ?? undefined, limit: 1 }),
    enabled: Boolean(classCode),
    staleTime: 60_000,
  });

  const last = latest.data?.items?.[0] ?? null;
  // 摘要只写「最近一次」：label 已经是「我的签到记录」，再拼一遍会撑爆折叠行
  const summary = last ? `最近 ${formatDateTime(last.checkedAt)} · ${last.statusLabel}` : null;

  if (!classCode) return null;

  return (
    <section className="space-y-2">
      <FoldCardRow
        icon={History}
        label="我的签到记录"
        summary={summary}
        open={open}
        onOpenChange={setOpen}
      >
        <MyRecords classCode={classCode} />
      </FoldCardRow>
    </section>
  );
}
