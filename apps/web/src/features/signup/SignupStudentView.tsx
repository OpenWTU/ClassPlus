import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  RefreshCw,
  Search,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import type { ActivityRow } from '@/features/checkin/types';
import { signupApi } from './api';
import {
  isActivityExpired,
  isPollLikeGroups,
  sortActivitiesForStudent,
  summarizeGroups,
} from './board';
import { GroupCard } from './GroupCard';
import { invalidateSignupAll, signupKeys } from './keys';
import {
  ACTIVE_STATUSES,
  ACTIVITY_STATUS_META,
  REG_STATUS_META,
  formatDateTime,
  formatRange,
  maxGroupsText,
} from './meta';
import { LivePollBreakdown } from './QuickPollPanel';
import { RosterCard } from './RosterCard';
import type { GroupRow, MySignupItem } from './types';

export interface SignupStudentViewProps {
  classCode: string | null;
  selectedActivityId: string | null;
  onSelectActivity: (id: string | null) => void;
  canOfficer?: boolean;
  onOpenCreate?: () => void;
}

const ACTIVE_SET = new Set<string>(ACTIVE_STATUSES);

/**
 * 学生参与视图（按活动选择）：
 *  - 左侧/顶部：按活动卡片浏览、搜索、切换，直接看到各活动的截止时间、组别数、报名人数与「我已报」徽章；
 *  - 右侧/主体：聚焦当前选中活动的说明、限报规则、全部组别卡片（一键报名/取消）、实时投票占比与录取候补名单；
 *  - 顶部「我的报名」抽屉/面板：一览本人全部报名记录并支持直达活动或取消。
 */
export function SignupStudentView({
  classCode,
  selectedActivityId,
  onSelectActivity,
  canOfficer,
  onOpenCreate,
}: SignupStudentViewProps) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [keyword, setKeyword] = useState('');
  const [mineOpen, setMineOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<{
    id: string;
    groupName: string;
    activityTitle: string;
  } | null>(null);
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);

  const activitiesQuery = useQuery({
    queryKey: signupKeys.openActivities(classCode),
    queryFn: () => signupApi.listOpenActivities(classCode ?? undefined),
    enabled: Boolean(classCode),
  });

  const mineQuery = useQuery({
    queryKey: signupKeys.mine(classCode),
    queryFn: () => signupApi.mine(classCode ?? undefined),
    enabled: Boolean(classCode),
  });

  const allActivities = useMemo(
    () => sortActivitiesForStudent(activitiesQuery.data?.items ?? []),
    [activitiesQuery.data?.items],
  );

  const myItems = useMemo(() => mineQuery.data?.items ?? [], [mineQuery.data?.items]);
  const myActiveItems = useMemo(
    () => myItems.filter((item) => ACTIVE_SET.has(item.status)),
    [myItems],
  );

  const myCountByActivity = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of myActiveItems) {
      map.set(item.activity.id, (map.get(item.activity.id) ?? 0) + 1);
    }
    return map;
  }, [myActiveItems]);

  const filteredActivities = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return allActivities;
    return allActivities.filter(
      (a) =>
        a.title.toLowerCase().includes(q) ||
        a.code.toLowerCase().includes(q) ||
        (a.description ?? '').toLowerCase().includes(q),
    );
  }, [allActivities, keyword]);

  // 自动选中第一个可用活动；若当前选中的已不在列表里则自动切回第一项
  const effectiveId = useMemo(() => {
    if (selectedActivityId && filteredActivities.some((a) => a.id === selectedActivityId)) {
      return selectedActivityId;
    }
    return filteredActivities[0]?.id ?? null;
  }, [filteredActivities, selectedActivityId]);

  useEffect(() => {
    if (effectiveId && effectiveId !== selectedActivityId) {
      onSelectActivity(effectiveId);
    }
  }, [effectiveId, selectedActivityId, onSelectActivity]);

  const selectedActivity: ActivityRow | null = useMemo(
    () => filteredActivities.find((a) => a.id === effectiveId) ?? null,
    [filteredActivities, effectiveId],
  );

  const groupsQuery = useQuery({
    queryKey: signupKeys.groups(effectiveId ?? ''),
    queryFn: () => signupApi.groups(effectiveId!),
    enabled: Boolean(effectiveId),
  });

  const rawGroups = useMemo(() => groupsQuery.data?.items ?? [], [groupsQuery.data?.items]);
  // 学生视角隐藏 M5（仅后台代报）组别，除非本人已经被班委代报进去
  const visibleGroups = useMemo(
    () =>
      rawGroups.filter(
        (g) => g.mode !== 'M5' || (g.mine && ACTIVE_SET.has(g.mine.status)),
      ),
    [rawGroups],
  );

  const limits = useMemo(
    () => ({
      maxGroups: groupsQuery.data?.maxGroups ?? selectedActivity?.signupMaxGroups ?? 2,
      myActiveCount: groupsQuery.data?.myActiveCount ?? 0,
    }),
    [groupsQuery.data?.maxGroups, groupsQuery.data?.myActiveCount, selectedActivity?.signupMaxGroups],
  );

  const stats = useMemo(() => summarizeGroups(visibleGroups), [visibleGroups]);
  const showPoll = useMemo(() => isPollLikeGroups(visibleGroups), [visibleGroups]);

  const registerMutation = useMutation({
    mutationFn: async (group: GroupRow) => {
      setBusyGroupId(group.id);
      return signupApi.register(group.id);
    },
    onSuccess: (res, group) => {
      invalidateSignupAll(queryClient, group.activityId, group.id);
      if (res.status === 'confirmed') {
        toast.success('报名成功', `已加入「${group.name}」`);
      } else if (res.status === 'waitlist') {
        toast.info('已加入候补队列', `「${group.name}」当前第 ${res.waitSeq ?? '?'} 位`);
      } else {
        toast.info('已提交报名申请', `「${group.name}」等待班委审核`);
      }
    },
    onError: (err) => {
      toast.error('报名失败', errorMessage(err));
    },
    onSettled: () => setBusyGroupId(null),
  });

  const cancelMutation = useMutation({
    mutationFn: (regId: string) => signupApi.cancel(regId),
    onSuccess: (res) => {
      invalidateSignupAll(queryClient, effectiveId ?? undefined);
      const promo = res.promoted ? `，候补同学已自动补位` : '';
      toast.success('已取消报名', `名额已释放${promo}`);
      setCancelTarget(null);
    },
    onError: (err) => {
      toast.error('取消失败', errorMessage(err));
    },
  });

  if (activitiesQuery.isLoading) {
    return (
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-2.5 lg:col-span-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-card" />
          ))}
        </div>
        <div className="space-y-3 lg:col-span-8">
          <Skeleton className="h-32 w-full rounded-card" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Skeleton className="h-44 w-full rounded-card" />
            <Skeleton className="h-44 w-full rounded-card" />
          </div>
        </div>
      </div>
    );
  }

  if (activitiesQuery.isError) {
    return (
      <Card className="p-6 text-center">
        <p className="text-[14px] font-medium text-fg">报名活动加载失败</p>
        <p className="mt-1 text-[12px] text-fg-muted">{errorMessage(activitiesQuery.error)}</p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => void activitiesQuery.refetch()}
        >
          重试
        </Button>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* 顶部工具条：搜索活动 + 我的报名入口 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-subtle"
            aria-hidden
          />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.currentTarget.value)}
            placeholder="搜索活动名称或说明…"
            className="h-9 pr-8 pl-9 text-[13px]"
            aria-label="搜索报名活动"
          />
          {keyword ? (
            <button
              type="button"
              onClick={() => setKeyword('')}
              aria-label="清空搜索"
              className="absolute top-1/2 right-2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded text-fg-subtle hover:bg-surface-hover hover:text-fg"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant={mineOpen ? 'primary' : 'outline'}
            size="sm"
            leftIcon={<ClipboardCheck className="size-4" />}
            onClick={() => setMineOpen((v) => !v)}
          >
            我的报名{myActiveItems.length > 0 ? ` (${myActiveItems.length})` : ''}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<RefreshCw className="size-3.5" />}
            loading={activitiesQuery.isFetching || groupsQuery.isFetching}
            onClick={() => {
              void activitiesQuery.refetch();
              void mineQuery.refetch();
              if (effectiveId) void groupsQuery.refetch();
            }}
          >
            刷新
          </Button>
        </div>
      </div>

      {/* 可折叠的「我的报名」快速面板 */}
      {mineOpen ? (
        <Card className="space-y-3 border-brand/30 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="size-4 text-brand" />
              <h2 className="text-[14px] font-semibold text-fg">我的报名记录</h2>
              <Badge tone="neutral">{myItems.length} 条</Badge>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setMineOpen(false)}>
              收起
            </Button>
          </div>
          {myItems.length === 0 ? (
            <p className="py-2 text-[12.5px] text-fg-muted">
              还没有报名记录，在下方选择一场活动并点击组别即可报名。
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {myItems.map((item: MySignupItem) => {
                const active = ACTIVE_SET.has(item.status);
                const statusMeta = REG_STATUS_META[item.status] ?? { label: item.status, tone: 'neutral' };
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2.5"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectActivity(item.activity.id);
                        setMineOpen(false);
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-fg hover:text-brand">
                          {item.activity.title}
                        </span>
                        <Badge tone={statusMeta.tone} dot>
                          {statusMeta.label}
                          {item.status === 'waitlist' && item.waitSeq ? ` #${item.waitSeq}` : ''}
                        </Badge>
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-fg-muted">
                        组别：{item.group.name} · {formatDateTime(item.createdAt)}
                      </p>
                    </button>
                    {active ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="shrink-0 text-danger hover:text-danger"
                        onClick={() =>
                          setCancelTarget({
                            id: item.id,
                            groupName: item.group.name,
                            activityTitle: item.activity.title,
                          })
                        }
                      >
                        取消
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      ) : null}

      {/* 无活动空态 */}
      {allActivities.length === 0 ? (
        <EmptyState
          title="当前没有开放报名的活动"
          description={
            canOfficer
              ? '还没有发布中的报名活动，点击下方按钮即可一步创建并发布。'
              : '班委发布报名活动后，会立刻出现在这里供你选择报名。'
          }
          action={
            canOfficer && onOpenCreate ? (
              <Button onClick={onOpenCreate}>新建报名活动</Button>
            ) : undefined
          }
        />
      ) : filteredActivities.length === 0 ? (
        <EmptyState
          size="sm"
          title="没有匹配的活动"
          description={`没有找到包含「${keyword}」的报名活动。`}
          action={
            <Button variant="outline" size="sm" onClick={() => setKeyword('')}>
              清空搜索
            </Button>
          }
        />
      ) : (
        /* 主体双栏：左侧按活动选择，右侧查看所选活动详情与组别 */
        <div className="grid gap-4 lg:grid-cols-12">
          {/* 活动选择列表 */}
          <aside className="space-y-2 lg:col-span-4">
            <div className="flex items-center justify-between px-0.5 text-[12px] text-fg-muted">
              <span>选择活动（{filteredActivities.length}）</span>
              <span>点击切换</span>
            </div>
            <div className="space-y-2">
              {filteredActivities.map((act) => {
                const selected = act.id === effectiveId;
                const expired = isActivityExpired(act);
                const myCount = myCountByActivity.get(act.id) ?? 0;
                const groupCount = act.groupCount ?? 0;
                const signupCount = act.signupCount ?? 0;
                return (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => onSelectActivity(act.id)}
                    className={cn(
                      'w-full rounded-card border p-3 text-left transition-all',
                      selected
                        ? 'border-brand bg-brand/[0.04] ring-1 ring-brand/30'
                        : 'border-border bg-surface hover:border-border-strong hover:bg-surface-2',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="line-clamp-2 text-[14px] font-semibold text-fg">
                        {act.title}
                      </span>
                      <Badge tone={expired ? 'neutral' : 'success'} dot className="shrink-0">
                        {expired ? '已截止' : '报名中'}
                      </Badge>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-fg-muted">
                      <span className="inline-flex items-center gap-1">
                        <CalendarClock className="size-3.5 text-fg-subtle" />
                        截止 {formatDateTime(act.endAt)}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 text-[11.5px]">
                      <span className="inline-flex items-center gap-2 text-fg-subtle tabular-nums">
                        <span>{groupCount} 个组别</span>
                        <span>·</span>
                        <span>{signupCount} 人已报</span>
                      </span>
                      {myCount > 0 ? (
                        <Badge tone="accent">我已报 {myCount} 组</Badge>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* 右侧：当前选中活动详情 + 组别 + 实时投票 + 名单 */}
          <main className="space-y-4 lg:col-span-8">
            {selectedActivity ? (
              <>
                <Card className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-[17px] font-semibold text-fg">
                          {selectedActivity.title}
                        </h2>
                        <Badge
                          tone={
                            isActivityExpired(selectedActivity)
                              ? 'neutral'
                              : ACTIVITY_STATUS_META[selectedActivity.status]?.tone ?? 'success'
                          }
                          dot
                        >
                          {isActivityExpired(selectedActivity)
                            ? '已截止'
                            : ACTIVITY_STATUS_META[selectedActivity.status]?.label ?? selectedActivity.status}
                        </Badge>
                      </div>
                      {selectedActivity.description ? (
                        <p className="text-[13px] leading-relaxed text-fg-muted">
                          {selectedActivity.description}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border/60 pt-2.5 text-[12px] text-fg-muted">
                    <span className="inline-flex items-center gap-1">
                      <CalendarClock className="size-3.5 text-fg-subtle" />
                      {formatRange(selectedActivity.startAt, selectedActivity.endAt)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Users className="size-3.5 text-fg-subtle" />
                      {maxGroupsText(limits.maxGroups)}
                      {limits.maxGroups > 0
                        ? `（我已占 ${limits.myActiveCount} / ${limits.maxGroups}）`
                        : limits.myActiveCount > 0
                          ? `（我已报 ${limits.myActiveCount} 组）`
                          : ''}
                    </span>
                    {!groupsQuery.isLoading ? (
                      <span className="tabular-nums text-fg-subtle">
                        共 {stats.groupCount} 组 · 已确认 {stats.confirmed} / {stats.capacity}
                      </span>
                    ) : null}
                  </div>
                </Card>

                {/* 组别卡片区 */}
                {groupsQuery.isLoading ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Skeleton className="h-44 w-full rounded-card" />
                    <Skeleton className="h-44 w-full rounded-card" />
                  </div>
                ) : groupsQuery.isError ? (
                  <Card className="p-5 text-center">
                    <p className="text-[13px] font-medium text-fg">组别加载失败</p>
                    <p className="mt-1 text-[12px] text-fg-muted">{errorMessage(groupsQuery.error)}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      onClick={() => void groupsQuery.refetch()}
                    >
                      重试
                    </Button>
                  </Card>
                ) : visibleGroups.length === 0 ? (
                  <EmptyState
                    size="sm"
                    title="该活动尚未开放可选组别"
                    description="请等待班委添加报名组别，或切换左侧其它活动。"
                  />
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {visibleGroups.map((group) => (
                      <GroupCard
                        key={group.id}
                        group={group}
                        activity={selectedActivity}
                        canManage={false}
                        limits={limits}
                        registering={registerMutation.isPending && busyGroupId === group.id}
                        cancelling={
                          cancelMutation.isPending &&
                          Boolean(group.mine) &&
                          cancelTarget?.id === group.mine?.id
                        }
                        onRegister={() => registerMutation.mutate(group)}
                        onCancel={(regId) =>
                          setCancelTarget({
                            id: regId,
                            groupName: group.name,
                            activityTitle: selectedActivity.title,
                          })
                        }
                      />
                    ))}
                  </div>
                )}

                {/* 若为互斥投票型活动，自动展示实时占比与分享 */}
                {showPoll ? (
                  <LivePollBreakdown title={selectedActivity.title} groups={visibleGroups} />
                ) : null}

                {/* 本活动的录取/候补名单 */}
                <RosterCard activityId={selectedActivity.id} />
              </>
            ) : null}
          </main>
        </div>
      )}

      {/* 取消报名二次确认弹窗 */}
      <Dialog
        open={Boolean(cancelTarget)}
        onOpenChange={(open) => {
          if (!open && !cancelMutation.isPending) setCancelTarget(null);
        }}
        title="确认取消报名？"
        description={
          cancelTarget
            ? `取消后将释放你在「${cancelTarget.activityTitle} · ${cancelTarget.groupName}」的名额，若有候补同学将自动递补。`
            : undefined
        }
        dismissible={!cancelMutation.isPending}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={cancelMutation.isPending}
              onClick={() => setCancelTarget(null)}
            >
              保留报名
            </Button>
            <Button
              variant="danger"
              loading={cancelMutation.isPending}
              onClick={() => {
                if (cancelTarget) cancelMutation.mutate(cancelTarget.id);
              }}
            >
              确认取消
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-fg-muted">
          如果只是想换报同一活动下的其它互斥组别，取消后即可立即选择新组别。
        </p>
      </Dialog>
    </div>
  );
}
