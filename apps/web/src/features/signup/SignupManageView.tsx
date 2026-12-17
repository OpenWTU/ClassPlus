import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, ClipboardList, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { GroupCard } from './GroupCard';
import { GroupFormDialog } from './GroupFormDialog';
import { RegistrationsDialog } from './RegistrationsDialog';
import { signupApi } from './api';
import { signupKeys } from './keys';
import { MODE_META, REG_STATUS_META, formatDateTime, formatRange } from './meta';
import { ACTIVITY_STATUS_META } from '@/features/checkin/meta';
import { checkinApi } from '@/features/checkin/api';
import type { GroupRow } from './types';

export interface SignupManageViewProps {
  classCode: string | null;
  /**
   * 刚新建的活动 id —— 建完直接落到它上面。
   *
   * 没有这个，「新建报名活动 → 建好 → 回管理页」看到的是列表第一位，
   * 班委得自己在下拉里翻出新建的那个（而且它还是草稿，混在一堆里很难认）。
   */
  initialActivityId?: string | null;
}

/**
 * 班委「管理」段：报名活动的组别、名额、明细、编辑、删除，一条不少。
 *
 * 这些能力**不是删掉**，而是移出学生主路径：学生进来只看见「我现在能报什么」，
 * 班委点「管理」才看到全量管理界面（含活动下拉——这里选活动是必要的，
 * 因为管理动作本来就是按活动维度的）。
 */
export function SignupManageView({ classCode, initialActivityId }: SignupManageViewProps) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const [activityId, setActivityId] = useState<string | null>(null);
  const [detailGroup, setDetailGroup] = useState<GroupRow | null>(null);
  /** 以组别 id 记录在途报名：并发时先返回的请求不会清掉后一条的 loading */
  const [pendingGroupIds, setPendingGroupIds] = useState<Set<string>>(() => new Set());
  const [formOpen, setFormOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<GroupRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<GroupRow | null>(null);

  /**
   * 发布 / 结束。
   *
   * 没有这一步，报名活动建出来就永远是草稿：学生看板按 `status=open` 过滤，
   * 管理页以前也按 `open` 过滤 —— 两边都看不到，等于建了个幽灵。
   */
  const setStatus = useMutation({
    mutationFn: (vars: { activityId: string; next: 'open' | 'closed'; classCode: string | null }) =>
      checkinApi.setStatus(vars.activityId, vars.next),
    onSuccess: (_data, vars) => {
      toast.success(vars.next === 'open' ? '活动已发布' : '活动已结束', vars.next === 'open'
        ? '学生现在可以在「报名」页看到组别'
        : '已报名的记录都保留，只是不能再报');
      void queryClient.invalidateQueries({ queryKey: signupKeys.manageActivities(vars.classCode) });
      void queryClient.invalidateQueries({ queryKey: signupKeys.openActivities(vars.classCode) });
      void queryClient.invalidateQueries({ queryKey: signupKeys.groups(vars.activityId) });
    },
    onError: (error) => toast.error('状态没改成功', errorMessage(error)),
  });

  /*
    管理视角必须列**全量**（含草稿、已结束）。

    原来这里和看板共用 `listOpenActivities`（带 `status=open`），于是
    「新建报名活动」建出来的草稿在管理页直接消失 —— 班委既看不到它，
    也没法发布它，草稿成了死胡同。这正是"管理页看不到我新建的活动"。
  */
  const activitiesQuery = useQuery({
    queryKey: signupKeys.manageActivities(classCode),
    queryFn: () => signupApi.listManageableActivities(classCode ?? undefined),
    enabled: Boolean(classCode),
  });

  /** `?? []` 每次渲染都会造新数组；包一层 useMemo，下游 useMemo 才会真正生效 */
  const activities = useMemo(() => activitiesQuery.data?.items ?? [], [activitiesQuery.data]);

  /*
    新建后要选中的活动。

    这里不能简单地 `setActivityId(newId)` 了事：新建的活动要等
    `manageActivities` 重新拉回来才出现在 `activities` 里，而「回落到第一个」
    那段逻辑（见下）会在数据还没到的那一帧把选择重置成 `activities[0]` ——
    于是刚建好的活动一次都选不中。

    所以用一个"想要的那个 id"（wantId）占位：数据没到就**先不回落**，
    等它出现再选中；数据到了却发现没有它（比如别人刚删了），才放弃并回落。
  */
  const [wantId, setWantId] = useState<string | null>(initialActivityId ?? null);
  useEffect(() => {
    if (initialActivityId) setWantId(initialActivityId);
  }, [initialActivityId]);

  // 选中：优先满足 wantId，其次保持当前，最后回落到第一个
  useEffect(() => {
    if (activities.length === 0) {
      if (activityId !== null) setActivityId(null);
      return;
    }
    if (wantId) {
      if (activities.some((item) => item.id === wantId)) {
        setActivityId(wantId);
        setWantId(null);
        return;
      }
      /*
        用 `isFetching` 而不是 `isLoading`：invalidate 触发的是**后台刷新**，
        这期间 `isLoading` 已经是 false（有旧数据），如果据此放弃等待，
        就会在新数据到达前把刚建的活动让位给上一个 —— 实测选中过上一场。
      */
      if (!activitiesQuery.isFetching && !activitiesQuery.isLoading) setWantId(null);
      else return;
    }
    if (!activityId || !activities.some((item) => item.id === activityId)) {
      setActivityId(activities[0].id);
    }
  }, [activities, activityId, wantId, activitiesQuery.isFetching, activitiesQuery.isLoading]);

  const groupsQuery = useQuery({
    queryKey: signupKeys.groups(activityId ?? ''),
    queryFn: () => signupApi.groups(activityId as string),
    enabled: Boolean(activityId),
  });

  const selectedActivity = activities.find((item) => item.id === activityId) ?? null;
  const groups = groupsQuery.data?.items ?? [];

  const register = useMutation({
    mutationFn: (vars: { groupId: string; activityId: string }) => signupApi.register(vars.groupId),
    onMutate: (vars) =>
      setPendingGroupIds((prev) => {
        const next = new Set(prev);
        next.add(vars.groupId);
        return next;
      }),
    onSuccess: (data, vars) => {
      void queryClient.invalidateQueries({ queryKey: ['activity', vars.activityId] });
      void queryClient.invalidateQueries({ queryKey: signupKeys.roster(vars.activityId) });
      void queryClient.invalidateQueries({ queryKey: signupKeys.minePrefix });
      const label = REG_STATUS_META[data.status]?.label ?? data.status;
      if (data.idempotent) toast.info('该同学已报名过该组别', label);
      else if (data.status === 'waitlist') toast.warning('已加入候补队列', `位次 #${data.waitSeq ?? '—'}`);
      else if (data.status === 'pending') toast.success('已提交报名', '等待审核');
      else toast.success('报名成功', label);
    },
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: (_data, _error, vars) =>
      setPendingGroupIds((prev) => {
        if (!prev.has(vars.groupId)) return prev;
        const next = new Set(prev);
        next.delete(vars.groupId);
        return next;
      }),
  });

  const removeGroup = useMutation({
    mutationFn: (vars: { groupId: string; activityId: string }) => signupApi.deleteGroup(vars.groupId),
    onSuccess: (_data, vars) => {
      toast.success('组别已删除');
      void queryClient.invalidateQueries({ queryKey: signupKeys.groups(vars.activityId) });
      void queryClient.invalidateQueries({ queryKey: signupKeys.roster(vars.activityId) });
      void queryClient.invalidateQueries({ queryKey: signupKeys.activityPrefix });
      setDeleteTarget(null);
    },
    onError: (error) => toast.error('删除失败', errorMessage(error)),
  });

  const openCreate = () => {
    setEditingGroup(null);
    setFormOpen(true);
  };

  const openEdit = (group: GroupRow) => {
    setEditingGroup(group);
    setFormOpen(true);
  };

  if (activitiesQuery.isLoading) {
    return <Skeleton className="h-16 w-full rounded-card" />;
  }

  if (activitiesQuery.isError) {
    return (
      <Card className="flex flex-col items-center gap-2 py-10 text-center">
        <p className="text-[13px] font-medium text-fg">活动加载失败</p>
        <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(activitiesQuery.error)}</p>
        <Button variant="outline" size="sm" onClick={() => void activitiesQuery.refetch()}>
          重试
        </Button>
      </Card>
    );
  }

  if (activities.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<ClipboardList className="size-5" />}
          title="当前没有开放报名的活动"
          description="先在上方新建报名活动，再回来建组别；学生只看得见开放中活动下的组别。"
        />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card padding="sm">
        <Field
          label="管理哪个活动"
          hint={
            selectedActivity
              ? `${formatRange(selectedActivity.startAt, selectedActivity.endAt)} · ${groups.length} 个组别`
              : '列出本班所有可报名的活动（含草稿与已结束）'
          }
        >
          <Select
            value={activityId ?? ''}
            onChange={(event) => setActivityId(event.target.value)}
            className="h-11 sm:h-9"
            options={activities.map((item) => ({
              value: item.id,
              label: `${item.title} · ${ACTIVITY_STATUS_META[item.status]?.label ?? item.status} · ${formatDateTime(item.startAt)}`,
            }))}
          />
        </Field>

        {/*
          草稿必须能从这里发布出去。
          否则「新建报名活动」建完就卡在草稿：学生看板按 open 过滤看不到，
          管理页以前也按 open 过滤看不到 —— 建了个幽灵。
        */}
        {selectedActivity ? (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-[10px] bg-surface-2 px-3 py-2">
            <span className="text-[12px] text-fg-muted">
              当前状态 · {ACTIVITY_STATUS_META[selectedActivity.status]?.label ?? selectedActivity.status}
              {selectedActivity.status === 'draft' ? '（学生还看不到）' : ''}
            </span>
            {selectedActivity.status === 'draft' || selectedActivity.status === 'paused' ? (
              <Button
                className="h-11 shrink-0 sm:h-9"
                loading={setStatus.isPending}
                onClick={() => setStatus.mutate({ activityId: selectedActivity.id, next: 'open', classCode })}
              >
                发布
              </Button>
            ) : selectedActivity.status === 'open' ? (
              <Button
                variant="outline"
                className="h-11 shrink-0 sm:h-9"
                loading={setStatus.isPending}
                onClick={() => setStatus.mutate({ activityId: selectedActivity.id, next: 'closed', classCode })}
              >
                结束报名
              </Button>
            ) : null}
          </div>
        ) : null}
      </Card>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-fg">组别</h2>
          <div className="flex flex-wrap items-center gap-2">
            {selectedActivity ? (
              <span className="inline-flex items-center gap-1 text-[12px] text-fg-muted">
                <CalendarDays className="size-3.5" aria-hidden />
                {selectedActivity.title}
              </span>
            ) : null}
            {activityId ? (
              <Button
                variant="outline"
                className="h-11 sm:h-9"
                leftIcon={<Plus className="size-4" />}
                onClick={openCreate}
              >
                新建组别
              </Button>
            ) : null}
          </div>
        </div>

        {groupsQuery.isError ? (
          <Card className="flex flex-col items-center gap-2 py-10 text-center">
            <p className="text-[13px] font-medium text-fg">组别加载失败</p>
            <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(groupsQuery.error)}</p>
            <Button variant="outline" size="sm" onClick={() => void groupsQuery.refetch()}>
              重试
            </Button>
          </Card>
        ) : groupsQuery.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 3 }).map((_, index) => (
              <Card key={index} className="space-y-3">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-3/4" />
                <Skeleton className="h-2 w-full" />
                <Skeleton className="h-11 w-full rounded-[10px]" />
              </Card>
            ))}
          </div>
        ) : groups.length === 0 ? (
          <Card>
            <EmptyState
              icon={<ClipboardList className="size-5" />}
              title="这个活动还没有组别"
              description="组别是报名的前提：建好之后学生才能在「报名」页看到并报名。"
              action={
                activityId ? (
                  <Button leftIcon={<Plus className="size-4" />} onClick={openCreate}>
                    新建组别
                  </Button>
                ) : undefined
              }
            />
          </Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {groups.map((group) => (
              <GroupCard
                key={group.id}
                group={group}
                canManage
                activityOpen={selectedActivity?.status === 'open'}
                limits={
                  groupsQuery.data
                    ? {
                        maxGroups: groupsQuery.data.maxGroups,
                        myActiveCount: groupsQuery.data.myActiveCount,
                      }
                    : undefined
                }
                registering={pendingGroupIds.has(group.id)}
                onRegister={() => register.mutate({ groupId: group.id, activityId: group.activityId })}
                onOpenDetail={() => setDetailGroup(group)}
                onEdit={() => openEdit(group)}
                onDelete={() => setDeleteTarget(group)}
                deleting={removeGroup.isPending && deleteTarget?.id === group.id}
              />
            ))}
          </div>
        )}
      </section>

      <RegistrationsDialog
        open={Boolean(detailGroup)}
        onOpenChange={(open) => {
          if (!open) setDetailGroup(null);
        }}
        group={detailGroup}
        activityId={detailGroup?.activityId ?? activityId ?? ''}
      />

      <GroupFormDialog
        open={formOpen}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) setEditingGroup(null);
        }}
        activityId={activityId ?? ''}
        group={editingGroup}
      />

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="删除组别？"
        description={
          deleteTarget
            ? `「${deleteTarget.name}」· ${MODE_META[deleteTarget.mode]?.label ?? deleteTarget.mode}`
            : undefined
        }
        dismissible={!removeGroup.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={removeGroup.isPending}>
              保留
            </Button>
            <Button
              variant="danger"
              loading={removeGroup.isPending}
              onClick={() =>
                deleteTarget &&
                removeGroup.mutate({ groupId: deleteTarget.id, activityId: deleteTarget.activityId })
              }
            >
              确认删除
            </Button>
          </>
        }
      >
        <ul className="list-disc space-y-1 pl-5 text-[12px] leading-relaxed text-fg-muted">
          <li>组里还有报名记录时不能被删除，先把人移出或取消报名。</li>
          <li>删除后学生看不到这个组别，已产生的记录不会自动清理。</li>
        </ul>
      </Dialog>
    </div>
  );
}
