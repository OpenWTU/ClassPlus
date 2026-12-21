import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  Copy,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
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
import type { ActivityRow, ActivityStatus } from '@/features/checkin/types';
import { signupApi } from './api';
import {
  filterActivities,
  isPollLikeGroups,
  sortActivitiesForManage,
  summarizeGroups,
  type ManageStatusFilter,
} from './board';
import { GroupCard } from './GroupCard';
import { GroupFormDialog } from './GroupFormDialog';
import { invalidateSignupAll, signupKeys } from './keys';
import { ACTIVITY_STATUS_META, formatDateTime, formatRange, maxGroupsText } from './meta';
import { LivePollBreakdown, QuickPollPanel } from './QuickPollPanel';
import { RegistrationsDialog } from './RegistrationsDialog';
import { RosterCard } from './RosterCard';
import { SignupActivityDialog } from './SignupActivityDialog';
import type { GroupRow } from './types';

export interface SignupManageViewProps {
  classCode: string | null;
  selectedActivityId: string | null;
  onSelectActivity: (id: string | null) => void;
  /** 由外部（页头按钮）触发新建活动时传入回调 */
  onOpenCreate: () => void;
}

const STATUS_TABS: Array<{ value: ManageStatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'open', label: '报名中' },
  { value: 'draft', label: '草稿' },
  { value: 'paused', label: '已暂停' },
  { value: 'closed', label: '已结束' },
];

/**
 * 班委活动与组别管理工作台（完全重写）：
 *  - 按状态筛选 + 搜索活动，左侧列表直观查看全部报名活动；
 *  - 选中活动后可直接：编辑活动、发布/暂停/结束/重开、复制活动（含组别）、删除活动（二次确认）；
 *  - 完整组别 CRUD（新建/编辑/删除）+ 报名明细审核/代报/移出/CSV 导出 + 快捷投票模板。
 */
export function SignupManageView({
  classCode,
  selectedActivityId,
  onSelectActivity,
  onOpenCreate,
}: SignupManageViewProps) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<ManageStatusFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [showPollTemplates, setShowPollTemplates] = useState(false);

  const [editingActivity, setEditingActivity] = useState<ActivityRow | null>(null);
  const [deletingActivity, setDeletingActivity] = useState<ActivityRow | null>(null);

  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<GroupRow | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<GroupRow | null>(null);
  const [detailGroup, setDetailGroup] = useState<GroupRow | null>(null);

  const activitiesQuery = useQuery({
    queryKey: signupKeys.manageActivities(classCode),
    queryFn: () => signupApi.listManageableActivities(classCode ?? undefined),
    enabled: Boolean(classCode),
  });

  const allActivities = useMemo(
    () => sortActivitiesForManage(activitiesQuery.data?.items ?? []),
    [activitiesQuery.data?.items],
  );

  const statusCounts = useMemo(() => {
    const counts: Record<ManageStatusFilter, number> = {
      all: allActivities.length,
      open: 0,
      draft: 0,
      paused: 0,
      closed: 0,
    };
    for (const a of allActivities) {
      if (a.status === 'open') counts.open += 1;
      else if (a.status === 'draft') counts.draft += 1;
      else if (a.status === 'paused') counts.paused += 1;
      else if (a.status === 'closed' || a.status === 'cancelled') counts.closed += 1;
    }
    return counts;
  }, [allActivities]);

  const filteredActivities = useMemo(
    () => filterActivities(allActivities, statusFilter, keyword),
    [allActivities, statusFilter, keyword],
  );

  const effectiveId = useMemo(() => {
    if (selectedActivityId && filteredActivities.some((a) => a.id === selectedActivityId)) {
      return selectedActivityId;
    }
    if (selectedActivityId && allActivities.some((a) => a.id === selectedActivityId)) {
      // 如果外部刚新建了草稿而当前筛选在「报名中」，自动切回「全部」让用户立刻看到它
      return selectedActivityId;
    }
    return filteredActivities[0]?.id ?? null;
  }, [filteredActivities, allActivities, selectedActivityId]);

  useEffect(() => {
    if (effectiveId && effectiveId !== selectedActivityId) {
      onSelectActivity(effectiveId);
    }
  }, [effectiveId, selectedActivityId, onSelectActivity]);

  const selectedActivity: ActivityRow | null = useMemo(
    () => allActivities.find((a) => a.id === effectiveId) ?? null,
    [allActivities, effectiveId],
  );

  const groupsQuery = useQuery({
    queryKey: signupKeys.groups(effectiveId ?? ''),
    queryFn: () => signupApi.groups(effectiveId!),
    enabled: Boolean(effectiveId),
  });

  const groups = useMemo(() => groupsQuery.data?.items ?? [], [groupsQuery.data?.items]);
  const stats = useMemo(() => summarizeGroups(groups), [groups]);
  const showPoll = useMemo(() => isPollLikeGroups(groups), [groups]);

  // ---------------------------------------------------------------- 活动操作 Mutations

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: ActivityStatus }) =>
      signupApi.setActivityStatus(id, status),
    onSuccess: (updated, vars) => {
      invalidateSignupAll(queryClient, updated.id);
      const label = ACTIVITY_STATUS_META[vars.status]?.label ?? vars.status;
      toast.success(`活动状态已更新为「${label}」`, updated.title);
    },
    onError: (err) => toast.error('状态变更失败', errorMessage(err)),
  });

  const duplicateMutation = useMutation({
    mutationFn: (id: string) => signupApi.duplicateActivity(id, true),
    onSuccess: (created) => {
      invalidateSignupAll(queryClient, created.id);
      setStatusFilter('all');
      onSelectActivity(created.id);
      const grpHint = created.copiedGroups ? `（已同步复制 ${created.copiedGroups} 个组别）` : '';
      toast.success('活动已复制为草稿', `${created.title}${grpHint}`);
    },
    onError: (err) => toast.error('复制活动失败', errorMessage(err)),
  });

  const deleteActivityMutation = useMutation({
    mutationFn: (id: string) => signupApi.deleteActivity(id),
    onSuccess: (_res, deletedId) => {
      invalidateSignupAll(queryClient);
      toast.success('活动已删除', deletingActivity?.title ?? '');
      const remaining = allActivities.filter((a) => a.id !== deletedId);
      onSelectActivity(remaining[0]?.id ?? null);
      setDeletingActivity(null);
    },
    onError: (err) => toast.error('删除活动失败', errorMessage(err)),
  });

  // ---------------------------------------------------------------- 组别操作 Mutations

  const deleteGroupMutation = useMutation({
    mutationFn: (group: GroupRow) => signupApi.deleteGroup(group.id),
    onSuccess: (_res, group) => {
      invalidateSignupAll(queryClient, group.activityId);
      toast.success('组别已删除', group.name);
      setDeletingGroup(null);
    },
    onError: (err) => toast.error('删除组别失败', errorMessage(err)),
  });

  if (activitiesQuery.isLoading) {
    return (
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-2 lg:col-span-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-20 w-full rounded-card" />
          ))}
        </div>
        <div className="space-y-3 lg:col-span-8">
          <Skeleton className="h-36 w-full rounded-card" />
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
        <p className="text-[14px] font-medium text-fg">管理列表加载失败</p>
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
      {/* 顶部筛选 + 操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {STATUS_TABS.map((t) => {
            const active = statusFilter === t.value;
            return (
              <button
                key={t.value}
                type="button"
                onClick={() => setStatusFilter(t.value)}
                className={cn(
                  'inline-flex h-8 items-center gap-1 rounded-full border px-3 text-[12px] font-medium transition-colors',
                  active
                    ? 'border-brand bg-brand text-brand-fg'
                    : 'border-border bg-surface text-fg-muted hover:bg-surface-hover hover:text-fg',
                )}
              >
                <span>{t.label}</span>
                <span className={cn('tabular-nums text-[11px]', active ? 'opacity-90' : 'text-fg-subtle')}>
                  {statusCounts[t.value]}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-48 sm:w-56">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle"
              aria-hidden
            />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.currentTarget.value)}
              placeholder="搜索活动…"
              className="h-8 pr-7 pl-8 text-[12.5px]"
              aria-label="搜索活动"
            />
            {keyword ? (
              <button
                type="button"
                onClick={() => setKeyword('')}
                aria-label="清空搜索"
                className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded text-fg-subtle hover:text-fg"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>

          <Button
            variant={showPollTemplates ? 'primary' : 'outline'}
            size="sm"
            leftIcon={<Sparkles className="size-3.5" />}
            onClick={() => setShowPollTemplates((v) => !v)}
          >
            快捷投票
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<RefreshCw className="size-3.5" />}
            loading={activitiesQuery.isFetching || groupsQuery.isFetching}
            onClick={() => {
              void activitiesQuery.refetch();
              if (effectiveId) void groupsQuery.refetch();
            }}
          >
            刷新
          </Button>
        </div>
      </div>

      {/* 可折叠的快捷投票模板 */}
      {showPollTemplates ? (
        <QuickPollPanel
          classCode={classCode}
          onCreatedPoll={(newId) => {
            setStatusFilter('all');
            onSelectActivity(newId);
            setShowPollTemplates(false);
          }}
        />
      ) : null}

      {/* 空态 */}
      {allActivities.length === 0 ? (
        <EmptyState
          title="还没有创建过报名活动"
          description="点击下方按钮，填好活动标题与组别即可一步发布。"
          action={
            <Button leftIcon={<Plus className="size-4" />} onClick={onOpenCreate}>
              新建报名活动
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* 左侧：活动列表 */}
          <aside className="space-y-2 lg:col-span-4">
            <div className="flex items-center justify-between px-0.5 text-[12px] text-fg-muted">
              <span>活动列表（{filteredActivities.length}）</span>
              <button
                type="button"
                onClick={onOpenCreate}
                className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
              >
                <Plus className="size-3.5" />
                新建
              </button>
            </div>

            {filteredActivities.length === 0 ? (
              <Card className="p-5 text-center">
                <p className="text-[13px] text-fg-muted">当前筛选下没有活动</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    setStatusFilter('all');
                    setKeyword('');
                  }}
                >
                  查看全部
                </Button>
              </Card>
            ) : (
              <div className="space-y-2">
                {filteredActivities.map((act) => {
                  const selected = act.id === effectiveId;
                  const meta = ACTIVITY_STATUS_META[act.status] ?? { label: act.status, tone: 'neutral' };
                  return (
                    <div
                      key={act.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectActivity(act.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectActivity(act.id);
                        }
                      }}
                      className={cn(
                        'group cursor-pointer rounded-card border p-3 transition-all',
                        selected
                          ? 'border-brand bg-brand/[0.04] ring-1 ring-brand/30'
                          : 'border-border bg-surface hover:border-border-strong hover:bg-surface-2',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="line-clamp-2 text-[13.5px] font-semibold text-fg">
                          {act.title}
                        </span>
                        <Badge tone={meta.tone} dot className="shrink-0">
                          {meta.label}
                        </Badge>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11.5px] text-fg-muted">
                        <span className="tabular-nums">
                          {act.groupCount ?? 0} 组 · {act.signupCount ?? 0} 人已报
                        </span>
                        <button
                          type="button"
                          title="删除活动"
                          aria-label={`删除活动 ${act.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeletingActivity(act);
                          }}
                          className="inline-flex size-6 items-center justify-center rounded text-fg-subtle opacity-70 transition-colors hover:bg-danger/10 hover:text-danger group-hover:opacity-100"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                      <p className="mt-1 text-[11px] text-fg-subtle">
                        截止 {formatDateTime(act.endAt)}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>

          {/* 右侧：活动管理工作区 */}
          <main className="space-y-4 lg:col-span-8">
            {selectedActivity ? (
              <>
                <Card className="space-y-3.5 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-[17px] font-semibold text-fg">
                          {selectedActivity.title}
                        </h2>
                        <Badge
                          tone={ACTIVITY_STATUS_META[selectedActivity.status]?.tone ?? 'neutral'}
                          dot
                        >
                          {ACTIVITY_STATUS_META[selectedActivity.status]?.label ?? selectedActivity.status}
                        </Badge>
                      </div>
                      {selectedActivity.description ? (
                        <p className="text-[13px] leading-relaxed text-fg-muted">
                          {selectedActivity.description}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-fg-muted">
                    <span className="inline-flex items-center gap-1">
                      <CalendarClock className="size-3.5 text-fg-subtle" />
                      {formatRange(selectedActivity.startAt, selectedActivity.endAt)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Users className="size-3.5 text-fg-subtle" />
                      {maxGroupsText(selectedActivity.signupMaxGroups)}
                    </span>
                    <span className="tabular-nums text-fg-subtle">
                      共 {stats.groupCount} 组 · 已确认 {stats.confirmed} / {stats.capacity}
                      {stats.pending > 0 ? ` · 待审 ${stats.pending}` : ''}
                    </span>
                  </div>

                  {/* 完整活动操作按钮条 */}
                  <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
                    {selectedActivity.status === 'draft' ? (
                      <Button
                        size="sm"
                        leftIcon={<Play className="size-3.5" />}
                        loading={statusMutation.isPending}
                        onClick={() =>
                          statusMutation.mutate({ id: selectedActivity.id, status: 'open' })
                        }
                      >
                        发布报名
                      </Button>
                    ) : null}

                    {selectedActivity.status === 'open' ? (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<Pause className="size-3.5" />}
                          loading={statusMutation.isPending}
                          onClick={() =>
                            statusMutation.mutate({ id: selectedActivity.id, status: 'paused' })
                          }
                        >
                          暂停报名
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<Square className="size-3.5" />}
                          loading={statusMutation.isPending}
                          onClick={() =>
                            statusMutation.mutate({ id: selectedActivity.id, status: 'closed' })
                          }
                        >
                          结束报名
                        </Button>
                      </>
                    ) : null}

                    {selectedActivity.status === 'paused' ? (
                      <>
                        <Button
                          size="sm"
                          leftIcon={<Play className="size-3.5" />}
                          loading={statusMutation.isPending}
                          onClick={() =>
                            statusMutation.mutate({ id: selectedActivity.id, status: 'open' })
                          }
                        >
                          恢复报名
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          leftIcon={<Square className="size-3.5" />}
                          loading={statusMutation.isPending}
                          onClick={() =>
                            statusMutation.mutate({ id: selectedActivity.id, status: 'closed' })
                          }
                        >
                          结束报名
                        </Button>
                      </>
                    ) : null}

                    {selectedActivity.status === 'closed' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        leftIcon={<RotateCcw className="size-3.5" />}
                        loading={statusMutation.isPending}
                        onClick={() =>
                          statusMutation.mutate({ id: selectedActivity.id, status: 'open' })
                        }
                      >
                        重新开放
                      </Button>
                    ) : null}

                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<Pencil className="size-3.5" />}
                      onClick={() => setEditingActivity(selectedActivity)}
                    >
                      编辑活动
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      leftIcon={<Copy className="size-3.5" />}
                      loading={duplicateMutation.isPending}
                      onClick={() => duplicateMutation.mutate(selectedActivity.id)}
                    >
                      复制活动
                    </Button>

                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto text-danger hover:bg-danger/10 hover:text-danger"
                      leftIcon={<Trash2 className="size-3.5" />}
                      onClick={() => setDeletingActivity(selectedActivity)}
                    >
                      删除活动
                    </Button>
                  </div>
                </Card>

                {/* 组别管理区 */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[14.5px] font-semibold text-fg">
                        报名组别（{groups.length}）
                      </h3>
                      <p className="text-[12px] text-fg-muted">
                        点击「明细」可审核待审申请、代报同学、移出成员或导出 CSV
                      </p>
                    </div>
                    <Button
                      size="sm"
                      leftIcon={<Plus className="size-4" />}
                      onClick={() => {
                        setEditingGroup(null);
                        setGroupDialogOpen(true);
                      }}
                    >
                      新建组别
                    </Button>
                  </div>

                  {groupsQuery.isLoading ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Skeleton className="h-44 w-full rounded-card" />
                      <Skeleton className="h-44 w-full rounded-card" />
                    </div>
                  ) : groupsQuery.isError ? (
                    <Card className="p-5 text-center">
                      <p className="text-[13px] text-danger">{errorMessage(groupsQuery.error)}</p>
                    </Card>
                  ) : groups.length === 0 ? (
                    <EmptyState
                      size="sm"
                      title="还没有报名组别"
                      description="至少新建一个组别，发布后同学才能报名。"
                      action={
                        <Button
                          size="sm"
                          leftIcon={<Plus className="size-4" />}
                          onClick={() => {
                            setEditingGroup(null);
                            setGroupDialogOpen(true);
                          }}
                        >
                          新建第一个组别
                        </Button>
                      }
                    />
                  ) : (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {groups.map((group) => (
                        <GroupCard
                          key={group.id}
                          group={group}
                          activity={selectedActivity}
                          canManage
                          onOpenDetail={() => setDetailGroup(group)}
                          onEdit={() => {
                            setEditingGroup(group);
                            setGroupDialogOpen(true);
                          }}
                          onDelete={() => setDeletingGroup(group)}
                          deleting={
                            deleteGroupMutation.isPending && deletingGroup?.id === group.id
                          }
                        />
                      ))}
                    </div>
                  )}
                </div>

                {showPoll ? (
                  <LivePollBreakdown title={selectedActivity.title} groups={groups} />
                ) : null}

                <RosterCard activityId={selectedActivity.id} />
              </>
            ) : (
              <EmptyState
                size="sm"
                title="请选择左侧的一场活动"
                description="选中后可编辑活动信息、管理组别、审核名单或删除活动。"
              />
            )}
          </main>
        </div>
      )}

      {/* 编辑活动弹窗 */}
      <SignupActivityDialog
        open={Boolean(editingActivity)}
        onOpenChange={(open) => {
          if (!open) setEditingActivity(null);
        }}
        classCode={classCode}
        activity={editingActivity}
      />

      {/* 删除活动二次确认 */}
      <Dialog
        open={Boolean(deletingActivity)}
        onOpenChange={(open) => {
          if (!open && !deleteActivityMutation.isPending) setDeletingActivity(null);
        }}
        title="确认删除该活动？"
        description={
          deletingActivity
            ? `确定删除「${deletingActivity.title}」吗？删除后将从活动列表与学生报名页移除（历史记录在数据库中归档保留）。`
            : undefined
        }
        dismissible={!deleteActivityMutation.isPending}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={deleteActivityMutation.isPending}
              onClick={() => setDeletingActivity(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              loading={deleteActivityMutation.isPending}
              onClick={() => {
                if (deletingActivity) deleteActivityMutation.mutate(deletingActivity.id);
              }}
            >
              确认删除
            </Button>
          </>
        }
      >
        {deletingActivity && (deletingActivity.signupCount ?? 0) > 0 ? (
          <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[12.5px] text-fg">
            注意：该活动当前已有 <strong>{deletingActivity.signupCount}</strong> 条有效报名记录。如需保留导出，建议先在组别明细中导出 CSV 再删除。
          </p>
        ) : (
          <p className="text-[13px] text-fg-muted">删除操作会立即生效，列表会自动切换到下一场活动。</p>
        )}
      </Dialog>

      {/* 新建/编辑组别弹窗 */}
      {selectedActivity ? (
        <GroupFormDialog
          open={groupDialogOpen}
          onOpenChange={setGroupDialogOpen}
          activityId={selectedActivity.id}
          group={editingGroup}
        />
      ) : null}

      {/* 删除组别二次确认 */}
      <Dialog
        open={Boolean(deletingGroup)}
        onOpenChange={(open) => {
          if (!open && !deleteGroupMutation.isPending) setDeletingGroup(null);
        }}
        title="确认删除组别？"
        description={
          deletingGroup ? `即将删除组别「${deletingGroup.name}」。` : undefined
        }
        dismissible={!deleteGroupMutation.isPending}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={deleteGroupMutation.isPending}
              onClick={() => setDeletingGroup(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              loading={deleteGroupMutation.isPending}
              onClick={() => {
                if (deletingGroup) deleteGroupMutation.mutate(deletingGroup);
              }}
            >
              确认删除
            </Button>
          </>
        }
      >
        {deletingGroup &&
        deletingGroup.confirmed + deletingGroup.waitlist + deletingGroup.pending > 0 ? (
          <p className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[12.5px] text-fg">
            该组别目前仍有{' '}
            <strong>
              {deletingGroup.confirmed + deletingGroup.waitlist + deletingGroup.pending}
            </strong>{' '}
            条有效报名，请先点「明细」移出或拒绝后再删除。
          </p>
        ) : (
          <p className="text-[13px] text-fg-muted">
            该组别当前无有效报名，删除后将连同已取消/已拒绝的历史记录一并清理。
          </p>
        )}
      </Dialog>

      {/* 组别报名明细弹窗 */}
      {selectedActivity ? (
        <RegistrationsDialog
          open={Boolean(detailGroup)}
          onOpenChange={(open) => {
            if (!open) setDetailGroup(null);
          }}
          group={detailGroup}
          activityId={selectedActivity.id}
        />
      ) : null}
    </div>
  );
}
