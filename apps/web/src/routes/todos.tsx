import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  CircleCheckBig,
  ListPlus,
  ListTodo,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Pagination } from '@/components/Pagination';
import {
  Button,
  Card,
  Dialog,
  EmptyState,
  FilterBar,
  InlineNotice,
  MetricStrip,
  PageContainer,
  QuickPills,
  Skeleton,
  useToast,
} from '@/components/ui';
import { todoApi } from '@/features/todo/api';
import { CollapseRow } from '@/features/todo/CollapseRow';
import { todoKeys } from '@/features/todo/keys';
import { bucketTodos, dueHint, formatDue, TODO_SCOPE_TABS } from '@/features/todo/meta';
import { NewTodoDialog } from '@/features/todo/NewTodoDialog';
import { TodoItem } from '@/features/todo/TodoItem';
import { TodoSection } from '@/features/todo/TodoSection';
import type { TodoRow, TodoScope } from '@/features/todo/types';
import { errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { formatCacheAge, loadOfflineCache, saveOfflineCache } from '@/lib/offline-cache';

const OPEN_SIZE = 100;
const DONE_PAGE_SIZE = 10;
const DONE_SIZE = 50;

/** 待办 `/todos`（全端响应式重构版） */
export function TodosPage() {
  const classCode = useClassCode();
  const { user, canOfficer, hasRole } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canAssign = canOfficer || hasRole(['class_officer', 'class_admin']);
  const mySno = user?.sno ?? '';

  const [scope, setScope] = useState<TodoScope>('my');
  const effectiveScope: TodoScope = canAssign ? scope : 'my';
  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<TodoRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TodoRow | null>(null);
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const [laterOpen, setLaterOpen] = useState(false);
  const [doneOpen, setDoneOpen] = useState(false);

  const openQuery = useQuery({
    queryKey: todoKeys.list(classCode, effectiveScope, 'open', 1),
    queryFn: () =>
      todoApi.list({
        classCode: classCode ?? undefined,
        scope: effectiveScope,
        status: 'open',
        page: 1,
        size: OPEN_SIZE,
      }),
    enabled: Boolean(classCode),
  });

  const summaryQuery = useQuery({
    queryKey: todoKeys.summary(classCode),
    queryFn: () => todoApi.summary(classCode ?? undefined),
    enabled: Boolean(classCode),
    staleTime: 30_000,
  });

  const doneQuery = useQuery({
    queryKey: todoKeys.list(classCode, effectiveScope, 'done', 1),
    queryFn: () =>
      todoApi.list({
        classCode: classCode ?? undefined,
        scope: effectiveScope,
        status: 'done',
        page: 1,
        size: DONE_SIZE,
      }),
    enabled: Boolean(classCode) && doneOpen,
  });

  // 缓存按用户隔离：待办是个人数据，换账号/退出后不能复用上一个人的本地缓存
  const todoCacheKey =
    classCode && user?.sno ? `todos:${user.sno}:${classCode}:${effectiveScope}` : null;
  useEffect(() => {
    if (todoCacheKey && openQuery.data) {
      saveOfflineCache(todoCacheKey, openQuery.data);
    }
  }, [todoCacheKey, openQuery.data]);
  const offlineTodoFallback = useMemo(
    () => (todoCacheKey && openQuery.isError ? loadOfflineCache<{ items: TodoRow[]; total: number }>(todoCacheKey) : null),
    [todoCacheKey, openQuery.isError],
  );
  const effectiveOpenData = openQuery.data ?? offlineTodoFallback?.data;
  const usingOfflineTodos = Boolean(!openQuery.data && offlineTodoFallback);
  const openItems = effectiveOpenData?.items;
  const buckets = useMemo(() => bucketTodos(openItems ?? []), [openItems]);
  const nowCount = buckets.overdue.length + buckets.today.length;
  const nextTodo =
    buckets.overdue[0] ?? buckets.today[0] ?? buckets.later[0] ?? buckets.undated[0] ?? null;
  const laterCount = buckets.later.length + buckets.undated.length;
  const focusHint = nextTodo
    ? nextTodo.overdue
      ? (dueHint(true, nextTodo.dueAt) ?? null)
      : nextTodo.dueAt
        ? `${formatDue(nextTodo.dueAt)} 截止`
        : null
    : null;
  const doneItems = useMemo(() => doneQuery.data?.items ?? [], [doneQuery.data]);

  const [donePage, setDonePage] = useState(1);
  useEffect(() => {
    setDonePage(1);
  }, [classCode, effectiveScope]);
  useEffect(() => {
    setFormOpen(false);
    setEditTarget(null);
    setDeleteTarget(null);
  }, [classCode]);

  const doneTotalPages = Math.max(1, Math.ceil(doneItems.length / DONE_PAGE_SIZE));
  const doneSafePage = Math.min(donePage, doneTotalPages);
  const pagedDoneItems = useMemo(
    () => doneItems.slice((doneSafePage - 1) * DONE_PAGE_SIZE, doneSafePage * DONE_PAGE_SIZE),
    [doneItems, doneSafePage],
  );

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: todoKeys.listPrefix });
    void queryClient.invalidateQueries({ queryKey: todoKeys.summary(classCode) });
  };

  const toggleMutation = useMutation({
    mutationFn: (todo: TodoRow) =>
      todo.status === 'done' ? todoApi.reopen(todo.id) : todoApi.done(todo.id),
    onMutate: (todo) => {
      setPendingIds((prev) => new Set(prev).add(todo.id));
    },
    onSuccess: (_data, todo) => {
      refresh();
      toast.success(todo.status === 'done' ? '已重新打开' : '已完成，干得漂亮');
    },
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: (_data, _error, todo) => {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(todo.id);
        return next;
      });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (todo: TodoRow) => todoApi.cancel(todo.id),
    onSuccess: () => {
      refresh();
      toast.success('待办已删除');
      setDeleteTarget(null);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const canToggle = (todo: TodoRow): boolean => {
    if (todo.kind === 'class' && !todo.assigneeSno) return true;
    if (!mySno) return false;
    return todo.assigneeSno === mySno || todo.createdBySno === mySno;
  };

  const canDelete = (todo: TodoRow): boolean =>
    (Boolean(mySno) && todo.createdBySno === mySno) || canOfficer;

  const canEdit = (todo: TodoRow): boolean =>
    todo.status !== 'cancelled' && ((Boolean(mySno) && todo.createdBySno === mySno) || canOfficer);

  const openCreate = () => {
    setEditTarget(null);
    setFormOpen(true);
  };

  const openEdit = (todo: TodoRow) => {
    setEditTarget(todo);
    setFormOpen(true);
  };

  const switchScope = (next: TodoScope) => {
    setScope(next);
    setLaterOpen(false);
    setDoneOpen(false);
  };

  const renderRows = (rows: TodoRow[]) =>
    rows.map((todo) => (
      <TodoItem
        key={todo.id}
        todo={todo}
        canToggle={canToggle(todo)}
        canDelete={canDelete(todo)}
        canEdit={canEdit(todo)}
        pending={pendingIds.has(todo.id)}
        onToggle={(target) => toggleMutation.mutate(target)}
        onDelete={(target) => setDeleteTarget(target)}
        onEdit={openEdit}
      />
    ));

  const emptyTitle = effectiveScope === 'class' ? '班级没有待办了' : '今天没有要做的';
  const emptyDescription =
    effectiveScope === 'class'
      ? canAssign
        ? '派一条班级待办（可指派给某人，也可以全班一起干）。'
        : '班委派活后会出现在这里，完成的人点一下勾选就行。'
      : '新建一条给自己定个截止时间，别忘在脑后。';

  const doneFold = (
    <>
      <CollapseRow
        label="已完成"
        count={doneQuery.data ? doneQuery.data.total : undefined}
        icon={<CircleCheckBig className="size-3.5" aria-hidden />}
        open={doneOpen}
        onToggle={() => setDoneOpen((prev) => !prev)}
      >
        {doneQuery.isLoading ? (
          <div className="space-y-1.5">
            {Array.from({ length: 2 }).map((_, index) => (
              <Skeleton key={index} className="h-11 w-full rounded-[10px]" />
            ))}
          </div>
        ) : doneQuery.isError ? (
          <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-border bg-surface-2 px-3 py-2">
            <p className="min-w-0 flex-1 text-[12px] text-fg-muted">
              {errorMessage(doneQuery.error)}
            </p>
            <Button variant="outline" size="sm" onClick={() => void doneQuery.refetch()}>
              重试
            </Button>
          </div>
        ) : doneItems.length === 0 ? (
          <p className="px-1 text-[12px] text-fg-subtle">还没有完成的待办。</p>
        ) : (
          <Card padding="none" className="overflow-hidden">
            <ul className="divide-y divide-border">{renderRows(pagedDoneItems)}</ul>
            {doneItems.length > DONE_PAGE_SIZE ? (
              <Pagination
                className="px-3 py-2"
                page={doneSafePage}
                size={DONE_PAGE_SIZE}
                total={doneItems.length}
                onChange={setDonePage}
              />
            ) : null}
          </Card>
        )}
      </CollapseRow>

      {doneQuery.data && doneQuery.data.total > doneItems.length ? (
        <p className="px-0.5 text-[11px] text-fg-subtle">
          共 {doneQuery.data.total} 条已完成，这里显示最近 {doneItems.length} 条。
        </p>
      ) : null}
    </>
  );

  return (
    <PageContainer maxWidth="narrow">
      {usingOfflineTodos && offlineTodoFallback ? (
        <InlineNotice tone="warning" title="当前处于离线只读模式">
          网络暂不可用，正在展示本地缓存的待办列表（更新于 {formatCacheAge(offlineTodoFallback.savedAt)}）。
        </InlineNotice>
      ) : null}
      <PageHeader
        title="待办"
        description={
          effectiveScope === 'class'
            ? '班级协作任务与指派追踪'
            : nowCount > 0
              ? `当前有 ${nowCount} 条待办需要今天处理`
              : '今天待办已全部清零'
        }
        actions={
          <Button size="sm" leftIcon={<ListPlus className="size-3.5" />} onClick={openCreate}>
            新建待办
          </Button>
        }
      />

      {summaryQuery.data ? (
        <MetricStrip
          columns={4}
          items={[
            {
              key: 'mine-open',
              label: '我的待办',
              value: summaryQuery.data.mine.open,
              active: effectiveScope === 'my',
              onClick: canAssign ? () => switchScope('my') : undefined,
            },
            {
              key: 'mine-overdue',
              label: '我的逾期',
              value: summaryQuery.data.mine.overdue,
              tone: summaryQuery.data.mine.overdue > 0 ? 'danger' : 'neutral',
            },
            {
              key: 'mine-done',
              label: '我的已完成',
              value: summaryQuery.data.mine.done,
              tone: 'success',
            },
            {
              key: 'class-open',
              label: '班级待办',
              value: summaryQuery.data.class.open,
              tone: 'brand',
              active: effectiveScope === 'class',
              onClick: canAssign ? () => switchScope('class') : undefined,
            },
          ]}
        />
      ) : null}

      {canAssign ? (
        <FilterBar
          actions={
            <span className="text-[12px] text-fg-muted">
              {nowCount > 0 ? `今日+逾期 ${nowCount} 条` : '当前无紧迫项'}
            </span>
          }
        >
          <QuickPills
            aria-label="待办范围切换"
            value={effectiveScope}
            onChange={(value) => switchScope(value as TodoScope)}
            options={TODO_SCOPE_TABS.map((item) => ({ value: item.value, label: item.label }))}
          />
        </FilterBar>
      ) : null}

      {!classCode ? (
        <Card>
          <EmptyState
            icon={<ListTodo className="size-5" />}
            title="还没有选择班级"
            description="在右上角切换到一个班级工作区后，就能管理待办了。"
          />
        </Card>
      ) : openQuery.isError && !usingOfflineTodos ? (
        <Card className="flex flex-col items-center gap-2 py-10 text-center">
          <p className="text-[13px] font-medium text-fg">待办加载失败</p>
          <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(openQuery.error)}</p>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="size-3.5" />}
            onClick={() => void openQuery.refetch()}
          >
            重试
          </Button>
        </Card>
      ) : openQuery.isLoading ? (
        <Card padding="none" className="divide-y divide-border">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="flex items-center gap-3 px-3 py-3">
              <Skeleton className="size-5 rounded-[6px]" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-2/5" />
                <Skeleton className="h-3 w-1/4" />
              </div>
            </div>
          ))}
        </Card>
      ) : buckets.overdue.length + buckets.today.length + laterCount === 0 ? (
        <>
          <Card>
            <EmptyState
              icon={<ListTodo className="size-5" />}
              title={emptyTitle}
              description={emptyDescription}
              action={
                <Button size="sm" leftIcon={<ListPlus className="size-4" />} onClick={openCreate}>
                  新建待办
                </Button>
              }
            />
          </Card>
          {doneFold}
        </>
      ) : (
        <>
          <Card padding="sm" className="flex flex-wrap items-baseline justify-between gap-2">
            {nowCount > 0 ? (
              <div>
                <p className="flex items-baseline gap-2">
                  <span
                    className={cn(
                      'text-[32px] font-semibold leading-none tabular-nums',
                      buckets.overdue.length > 0 ? 'text-danger' : 'text-fg',
                    )}
                  >
                    {nowCount}
                  </span>
                  <span className="text-[13px] font-medium text-fg-muted">条今日待处理</span>
                </p>
                {nextTodo ? (
                  <p className="mt-1.5 line-clamp-1 text-[12px] text-fg-muted">
                    最紧 · {nextTodo.title}
                    {focusHint ? ` · ${focusHint}` : ''}
                  </p>
                ) : null}
              </div>
            ) : (
              <div>
                <p className="text-[16px] font-semibold text-fg">今天没有紧迫待办</p>
                {nextTodo ? (
                  <p className="mt-1 line-clamp-1 text-[12px] text-fg-muted">
                    下一件 · {nextTodo.title}
                    {nextTodo.dueAt ? ` · ${formatDue(nextTodo.dueAt)}` : ''}
                  </p>
                ) : null}
              </div>
            )}
          </Card>

          {buckets.overdue.length > 0 ? (
            <TodoSection title="已逾期" count={buckets.overdue.length} tone="danger">
              {renderRows(buckets.overdue)}
            </TodoSection>
          ) : null}

          {buckets.today.length > 0 ? (
            <TodoSection title="今天到期" count={buckets.today.length} tone="warning">
              {renderRows(buckets.today)}
            </TodoSection>
          ) : null}

          {laterCount > 0 ? (
            <CollapseRow
              label="以后到期"
              count={laterCount}
              icon={<CalendarClock className="size-3.5" aria-hidden />}
              open={laterOpen}
              onToggle={() => setLaterOpen((prev) => !prev)}
            >
              <Card padding="none" className="overflow-hidden">
                <ul className="divide-y divide-border">
                  {renderRows([...buckets.later, ...buckets.undated])}
                </ul>
              </Card>
            </CollapseRow>
          ) : null}

          {openQuery.data && openQuery.data.total > (openItems?.length ?? 0) ? (
            <p className="px-0.5 text-[11px] text-fg-subtle">
              共 {openQuery.data.total} 条未完成，这里显示最早到期的 {openItems?.length ?? 0} 条。
            </p>
          ) : null}

          {doneFold}
        </>
      )}

      <NewTodoDialog
        open={formOpen}
        onOpenChange={(next) => {
          setFormOpen(next);
          if (!next) setEditTarget(null);
        }}
        classCode={classCode}
        canAssign={canAssign}
        todo={editTarget}
        defaultKind={canAssign && effectiveScope === 'class' ? 'class' : 'personal'}
      />

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null);
        }}
        title="删除待办"
        description={deleteTarget?.title}
        dismissible={!cancelMutation.isPending}
        footer={
          <>
            <Button
              variant="outline"
              disabled={cancelMutation.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              loading={cancelMutation.isPending}
              leftIcon={<Trash2 className="size-4" />}
              onClick={() => deleteTarget && cancelMutation.mutate(deleteTarget)}
            >
              删除
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-muted">
          删除后这条待办会标记为「已取消」，从列表里消失（历史记录仍保留在数据库里）。
          {deleteTarget?.kind === 'class' ? ' 这是班级待办，全班都会看不到它。' : ''}
        </p>
      </Dialog>
    </PageContainer>
  );
}
