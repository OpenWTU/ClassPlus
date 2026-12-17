/**
 * 班委视角的签到管理页（原 `CheckinPage` 全量搬过来，**不删任何能力**）。
 *
 * 学生视角不再被这些块牵着走：搜索框、ACTIVITY_FILTERS、新建活动、卡片网格、
 * 我的签到整块都在这里，只在「管理」分段渲染。统计卡 / 明细 / 批量代签 / 扫码 /
 * 导出 xlsx 仍在活动详情页（`/checkin/$activityId`）原样保留。
 */

import { useQuery } from '@tanstack/react-query';
import {
  CalendarCheck,
  CalendarPlus,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  MapPinOff,
  Plus,
  RefreshCw,
  ScanLine,
  Search,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Pagination } from '@/components/Pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { StatusCard } from './StatusCard';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs } from '@/components/ui/tabs';
import { errorMessage } from '@/lib/api';
import { useClassCode } from '@/lib/auth';
import { ActivityCard } from './ActivityCard';
import { MyRecords } from './MyRecords';
import { NewActivityDialog } from './NewActivityDialog';
import { ScanCheckinDialog } from './ScanCheckinDialog';
import { TodayCoursesBar } from './TodayCoursesBar';
import { checkinApi } from './api';
import { checkinKeys } from './keys';
import { ACTIVITY_FILTERS, derivePhase } from './meta';
import type { ActivityFilter } from './meta';
import { useCheckinFocus } from './useCheckinFocus';
import type { ActivityRow, CheckinPhase } from './types';

const SEARCH_DEBOUNCE_MS = 300;
const CHECKINABLE_PHASES: readonly CheckinPhase[] = ['checkin', 'late', 'checkout'];

type ActivityWithPhase = ActivityRow & { phase?: CheckinPhase };

function phaseOf(activity: ActivityWithPhase, now: number): CheckinPhase {
  return activity.phase ?? derivePhase(activity, now);
}

/** 「其它活动」每页 10 个：已结束的活动会越攒越多 */
const ACTIVITY_PAGE_SIZE = 10;

interface ActivityGroup {
  key: 'checkinable' | 'others';
  title: string;
  hint: string | null;
  items: ActivityRow[];
}

/** 按相位置顶分组：`checkin | late | checkout` → 「可以打卡」，其余 → 「其它活动」 */
function groupByPhase(activities: ActivityRow[], now: number): ActivityGroup[] {
  const checkinable: ActivityRow[] = [];
  const others: ActivityRow[] = [];

  for (const activity of activities) {
    const phase = phaseOf(activity as ActivityWithPhase, now);
    /**
     * 只有「已发布(open)」且处于签到相位才算可以打卡。
     * 草稿/暂停/已结束的活动即使时间正好落在窗口内也不算 —— 它们点开
     * 签到按钮也是禁用的，放进「可以打卡」只会误导班委。
     */
    const canCheckin = activity.status === 'open' && CHECKINABLE_PHASES.includes(phase);
    (canCheckin ? checkinable : others).push(activity);
  }

  const groups: ActivityGroup[] = [
    { key: 'checkinable', title: '可以打卡', hint: '现在点开就能签到', items: checkinable },
    { key: 'others', title: '其它活动', hint: null, items: others },
  ];
  return groups.filter((group) => group.items.length > 0);
}

export interface CheckinManageViewProps {
  /** 「我的签到」分段（小卡点击切回去） */
  onOpenMine: () => void;
}

export function CheckinManageView({ onOpenMine }: CheckinManageViewProps) {
  const classCode = useClassCode();
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    const next = searchInput.trim();
    if (next === searchTerm) return;
    const timer = window.setTimeout(() => setSearchTerm(next), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchInput, searchTerm]);

  const activitiesQuery = useQuery({
    queryKey: [...checkinKeys.list(classCode, filter === 'all' ? undefined : filter), searchTerm] as const,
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
  const activities = useMemo(() => activitiesQuery.data?.items ?? [], [activitiesQuery.data]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const groups = useMemo(() => groupByPhase(activities, now), [activities, now]);

  /**
   * 按分组记页码 —— 只给「其它活动」用。
   *
   * 「可以打卡」天然只有当前正在进行的那几个，不参与分页：
   * 正在签到的活动绝不能被翻到第二页去。
   * 「其它活动」装着草稿/即将开始/已结束，已结束的会越攒越多，必须分页。
   */
  const [groupPages, setGroupPages] = useState<Record<string, number>>({});
  // 换筛选或换搜索词时回到第 1 页，否则可能停在一个不存在的页码上
  useEffect(() => {
    setGroupPages({});
  }, [filter, searchTerm]);

  /** 某分组当前页（夹在合法范围内：筛选后数量变少时不会停在空页） */
  const pageOf = (group: ActivityGroup): number => {
    const totalPages = Math.max(1, Math.ceil(group.items.length / ACTIVITY_PAGE_SIZE));
    return Math.min(groupPages[group.key] ?? 1, totalPages);
  };

  /** 某分组当前页的条目 */
  const pageSlice = (group: ActivityGroup): ActivityRow[] => {
    const start = (pageOf(group) - 1) * ACTIVITY_PAGE_SIZE;
    return group.items.slice(start, start + ACTIVITY_PAGE_SIZE);
  };
  const scanOptions = useMemo(
    () => activities.map((item) => ({ id: item.id, title: item.title })),
    [activities],
  );
  const searching = searchTerm.length > 0;

  return (
    <div className="space-y-4">
      <MyCheckinStrip onOpenMine={onOpenMine} />

      <div className="flex flex-wrap items-center gap-2">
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
          className="min-w-0 flex-1"
        />
        <Button
          variant="outline"
          leftIcon={<ScanLine className="size-4" />}
          onClick={() => setScanOpen(true)}
        >
          扫码签到
        </Button>
        <Button leftIcon={<CalendarPlus className="size-4" />} onClick={() => setCreateOpen(true)}>
          新建活动
        </Button>
      </div>

      <TodayCoursesBar classCode={classCode ?? null} />

      <Tabs
        variant="pill"
        items={ACTIVITY_FILTERS.map((item) => ({ value: item.value, label: item.label }))}
        value={filter}
        onChange={(value) => setFilter(value as ActivityFilter)}
      />

      {!classCode ? (
        <Card>
          <EmptyState
            title="还没有选择班级"
            description="在右上角切换到一个班级工作区后，就能看到该班的活动了。"
          />
        </Card>
      ) : activitiesQuery.isError ? (
        <Card className="flex flex-col items-center gap-2 py-10 text-center">
          <p className="text-[13px] font-medium text-fg">活动加载失败</p>
          <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(activitiesQuery.error)}</p>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="size-3.5" />}
            onClick={() => void activitiesQuery.refetch()}
          >
            重试
          </Button>
        </Card>
      ) : activitiesQuery.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <Card key={index} className="space-y-3">
              <Skeleton className="h-4 w-3/5" />
              <Skeleton className="h-3 w-2/5" />
              <Skeleton className="h-2 w-full" />
            </Card>
          ))}
        </div>
      ) : activities.length === 0 ? (
        <Card>
          <EmptyState
            title={
              searching
                ? `没有匹配「${searchTerm}」的活动`
                : filter === 'all'
                  ? '还没有活动'
                  : '这个筛选下没有活动'
            }
            description={
              searching
                ? '换个关键词试试，或者清空搜索框看全部活动。'
                : '新建一个活动，发布后学生就能扫码或定位签到。'
            }
            action={
              filter === 'all' && !searching ? (
                <Button size="sm" leftIcon={<Plus className="size-4" />} onClick={() => setCreateOpen(true)}>
                  新建活动
                </Button>
              ) : null
            }
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {groups.map((group) => (
            <section key={group.key} className="space-y-2">
              <div className="flex items-center gap-2">
                <h2 className="text-[13px] font-medium text-fg">{group.title}</h2>
                <Badge tone={group.key === 'checkinable' ? 'success' : 'neutral'}>
                  {group.items.length}
                </Badge>
                {group.hint ? <span className="text-[11px] text-fg-subtle">{group.hint}</span> : null}
              </div>
              {(() => {
                const paged = group.key === 'others' ? pageSlice(group) : group.items;
                return (
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {paged.map((activity) => (
                      <ActivityCard key={activity.id} activity={activity} />
                    ))}
                  </div>
                );
              })()}
              {group.key === 'others' && group.items.length > ACTIVITY_PAGE_SIZE ? (
                <Pagination
                  page={pageOf(group)}
                  size={ACTIVITY_PAGE_SIZE}
                  total={group.items.length}
                  onChange={(next) => setGroupPages((prev) => ({ ...prev, [group.key]: next }))}
                />
              ) : null}
            </section>
          ))}
        </div>
      )}

      {classCode ? <MyRecords classCode={classCode} /> : null}

      <NewActivityDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        classCode={classCode}
        onCreated={() => {
          setFilter('all');
          setSearchInput('');
          setSearchTerm('');
        }}
      />

      <ScanCheckinDialog
        open={scanOpen}
        onOpenChange={setScanOpen}
        activityOptions={scanOptions}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 「我今天要签到的」小卡：与学生的结论屏共用同一套解析                         */
/* -------------------------------------------------------------------------- */

function MyCheckinStrip({ onOpenMine }: { onOpenMine: () => void }) {
  // 只回显状态：不要在这里再触发一次自动定位/提交
  const focus = useCheckinFocus({ autoRun: false });

  const text = (() => {
    switch (focus.phase) {
      case 'resolving':
        return '正在确认…';
      case 'idle':
        return focus.item ? `${focus.item.title} · 可以签到了` : '可以签到了';
      case 'waiting':
        return focus.item ? `${focus.item.title} · ${focus.openAtText} 开放` : '签到还没开放';
      case 'needs-permission':
        return '可以签到了 · 点进来定位';
      case 'locating':
        return '正在获取位置…';
      case 'signing':
        return '正在提交…';
      case 'needs-qr':
        return focus.item ? `${focus.item.title} · 等你扫码` : '等你扫码';
      case 'manual':
        return focus.item ? `${focus.item.title} · 班委点名，无需操作` : '班委点名，无需操作';
      case 'done':
        return focus.checkedAtText ? `已签到 ${focus.checkedAtText}` : '已签到';
      case 'done-out':
        return focus.checkedAtText ? `已签退 ${focus.checkedAtText}` : '已签退';
      case 'outside-fence':
        return `你在围栏外${focus.distText ? `（距教室 ${focus.distText}）` : ''}`;
      case 'on-leave':
        return '已请假，无需签到';
      case 'closed':
        return '签到已关闭';
      case 'error':
        return focus.notice?.title ?? '签到异常';
      case 'nothing':
      default:
        return '现在没有要签的到';
    }
  })();

  // 与学生的结论屏共用 StatusCard 的紧凑版：图标圆底 + 状态词 + 一句上下文
  const { tone, icon } = (() => {
    switch (focus.phase) {
      case 'done':
      case 'done-out':
        return { tone: 'success' as const, icon: CircleCheck };
      case 'outside-fence':
        return { tone: 'danger' as const, icon: MapPinOff };
      case 'error':
        return { tone: 'warning' as const, icon: CircleAlert };
      case 'idle':
        return { tone: 'brand' as const, icon: CalendarCheck };
      default:
        return { tone: 'neutral' as const, icon: Clock };
    }
  })();

  return (
    <button
      type="button"
      onClick={onOpenMine}
      className="w-full text-left transition-transform active:scale-[0.995] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
    >
      <StatusCard
        compact
        tone={tone}
        icon={icon}
        label="我今天要签到的"
        context={text}
        actions={<ChevronRight className="size-4 shrink-0 text-fg-subtle" aria-hidden />}
      />
    </button>
  );
}
