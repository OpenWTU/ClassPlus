import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CircleCheckBig, ListPlus, ListTodo, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/Pagination';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { todoApi } from '@/features/todo/api';
import { CollapseRow } from '@/features/todo/CollapseRow';
import { Segmented } from '@/features/signup/Segmented';
import { todoKeys } from '@/features/todo/keys';
import { bucketTodos, dueHint, formatDue, TODO_SCOPE_TABS } from '@/features/todo/meta';
import { NewTodoDialog } from '@/features/todo/NewTodoDialog';
import { TodoItem } from '@/features/todo/TodoItem';
import { TodoSection } from '@/features/todo/TodoSection';
import type { TodoRow, TodoScope } from '@/features/todo/types';

/** 未完成最多拉 100 条（服务端上限 200）；分区的判断全在前端做，首屏只渲染今天相关的 */
const OPEN_SIZE = 100;
/** 已完成列表每页 10 条：超过就分页，别一路滚到底 */
const DONE_PAGE_SIZE = 10;
/** 「已完成」只在展开时才请求 */
const DONE_SIZE = 50;

/**
 * 待办 /todos
 * ---------------------------------------------------------------
 * 一屏一结论：顶部只有一个 40px 的数字（今天+逾期共几条要处理），
 * 下面两块分区「已逾期」「今天到期」，行内勾选即完成（不跳页、不刷新整表）。
 * 「以后到期」「已完成」收进折叠行，收起时不挂载子树。
 * 统计卡（4 张）、状态筛选 tab（3 个）全部删除 —— 数字已经在结论行里。
 *
 * 班委：顶部多一个「我的 / 班级」分段控件，班级待办与新建待办能力一条不少；
 * 学生视图不渲染这个分段（班级待办不是学生要处理的事）。
 */
export function TodosPage() {
  const classCode = useClassCode();
  const { user, canOfficer, hasRole } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canAssign = canOfficer || hasRole(['class_officer', 'class_admin']);
  const mySno = user?.sno ?? '';

  const [scope, setScope] = useState<TodoScope>('my');
  /**
   * 实际生效的 scope：非班委一律按「我的」处理。
   * 否则班委在「班级」分页时切到一个自己是学生的班级（或降权预览），
   * 分段控件消失但 scope 仍停在 class，列表会继续按班级口径请求。
   */
  const effectiveScope: TodoScope = canAssign ? scope : 'my';
  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<TodoRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TodoRow | null>(null);
  /** 并发点击多条时每行独立 pending，单个 id 会被后完成的请求提前清空 */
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

  /**
   * 顶部统计（GET /todos/summary）。
   *
   * 这里原先没有接 —— 改版把 4 张卡删掉、改成用列表现算，
   * 但后端 summary 一直没有调用方成了孤儿。统计口径（尤其「逾期」）
   * 交给后端算更准：列表只取第一页，算不出全局逾期数。
   */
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

  const openItems = openQuery.data?.items;
  const buckets = useMemo(() => bucketTodos(openItems ?? []), [openItems]);
  const nowCount = buckets.overdue.length + buckets.today.length;
  /** 最紧的一条：逾期 > 今天 > 以后 > 无截止 */
  const nextTodo =
    buckets.overdue[0] ?? buckets.today[0] ?? buckets.later[0] ?? buckets.undated[0] ?? null;
  const laterCount = buckets.later.length + buckets.undated.length;
  /** 结论行第二眼：逾期只说「已逾期 3 小时」，其余的给「今天 22:00 截止」 */
  const focusHint = nextTodo
    ? nextTodo.overdue
      ? (dueHint(true, nextTodo.dueAt) ?? null)
      : nextTodo.dueAt
        ? `${formatDue(nextTodo.dueAt)} 截止`
        : null
    : null;
  /** `?? []` 每次渲染都会造新数组；包一层 useMemo，下游 useMemo 才会真正生效 */
  const doneItems = useMemo(() => doneQuery.data?.items ?? [], [doneQuery.data]);

  /** 已完成分页（切筛选/切班级时回到第 1 页） */
  const [donePage, setDonePage] = useState(1);
  useEffect(() => {
    setDonePage(1);
  }, [classCode, effectiveScope]);
  // 切班后旧班待办的编辑/删除/新建弹窗不能继续留在旧对象上（提交会落到新班）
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
    // summary 有 30s staleTime，完成/重开/删除后不主动失效会让顶部数字停在旧值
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

  /**
   * 勾选框可用：全班待办任何成员可完成；否则只有指派对象 / 创建者。
   * 后端 assertCanToggle 不认班委例外，前端多给入口只会换来 403。
   */
  const canToggle = (todo: TodoRow): boolean => {
    if (todo.kind === 'class' && !todo.assigneeSno) return true;
    if (!mySno) return false;
    return todo.assigneeSno === mySno || todo.createdBySno === mySno;
  };

  // 后端 `assertCreatorOrAdmin` 放行创建者与**班委**，前端别只要班长
  const canDelete = (todo: TodoRow): boolean =>
    (Boolean(mySno) && todo.createdBySno === mySno) || canOfficer;

  /** 编辑入口：创建者 / 班长；已取消的待办后端会拒（`todo_cancelled`），干脆不给入口 */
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

  /** 「已完成」折叠块：空态下也保留入口，否则完成最后一条后再也看不到历史 */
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
            <Button
              variant="outline"
              size="sm"
              className="h-11 sm:h-8"
              onClick={() => void doneQuery.refetch()}
            >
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
    <div className="space-y-5">
      {/* 构件 2 · PageStrip：左标题 + 右一行上下文（几条要处理） */}
      <div className="flex min-h-10 items-end justify-between gap-2 border-b border-border pb-2">
        <h1 className="text-[15px] font-semibold text-fg">待办</h1>
        <span className="text-[11px] text-fg-subtle">
          {effectiveScope === 'class' ? '全班共担' : nowCount > 0 ? `${nowCount} 条要处理` : '都清完了'}
        </span>
      </div>

      {summaryQuery.data ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            { key: 'mine-open', label: '我的待办', value: summaryQuery.data.mine.open, tone: 'text-fg' },
            { key: 'mine-overdue', label: '我的逾期', value: summaryQuery.data.mine.overdue, tone: 'text-danger' },
            { key: 'mine-done', label: '我的已完成', value: summaryQuery.data.mine.done, tone: 'text-fg-muted' },
            { key: 'class-open', label: '班级待办', value: summaryQuery.data.class.open, tone: 'text-fg' },
          ].map((item) => (
            <div
              key={item.key}
              className="rounded-[10px] border border-border bg-surface-2/50 px-3 py-2"
            >
              <p className="text-[11px] text-fg-subtle">{item.label}</p>
              <p className={`mt-0.5 text-[18px] font-semibold tabular-nums ${item.tone}`}>
                {item.value}
              </p>
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        {canAssign ? (
          <Segmented
            className="w-40"
            value={effectiveScope}
            onChange={(value) => switchScope(value as TodoScope)}
            options={TODO_SCOPE_TABS.map((item) => ({ value: item.value, label: item.label }))}
          />
        ) : (
          <span />
        )}
        <Button
          variant="outline"
          leftIcon={<ListPlus className="size-4" />}
          className="h-11"
          onClick={openCreate}
        >
          新建待办
        </Button>
      </div>

      {!classCode ? (
        <Card>
          <EmptyState
            icon={<ListTodo className="size-5" />}
            title="还没有选择班级"
            description="在右上角切换到一个班级工作区后，就能管理待办了。"
          />
        </Card>
      ) : openQuery.isError ? (
        <Card className="flex flex-col items-center gap-2 py-10 text-center">
          <p className="text-[13px] font-medium text-fg">待办加载失败</p>
          <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(openQuery.error)}</p>
          <Button
            variant="outline"
            size="sm"
            className="h-11"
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
                <Button
                  size="sm"
                  className="h-11"
                  leftIcon={<ListPlus className="size-4" />}
                  onClick={openCreate}
                >
                  新建待办
                </Button>
              }
            />
          </Card>
          {doneFold}
        </>
      ) : (
        <>
          {/* 结论：一屏只回答「现在有几件事要处理」 */}
          <section aria-label="要处理的数量">
            {nowCount > 0 ? (
              <>
                <p className="flex items-baseline gap-2">
                  <span
                    className={cn(
                      'text-[40px] font-semibold leading-none tabular-nums',
                      buckets.overdue.length > 0 ? 'text-danger' : 'text-fg',
                    )}
                  >
                    {nowCount}
                  </span>
                  <span className="text-[13px] font-medium text-fg-muted">条要处理</span>
                </p>
                {nextTodo ? (
                  <p className="mt-2 line-clamp-1 text-[12px] text-fg-muted">
                    最紧 · {nextTodo.title}
                    {focusHint ? ` · ${focusHint}` : ''}
                  </p>
                ) : null}
              </>
            ) : (
              <>
                <p className="text-[22px] font-medium leading-tight text-fg-muted">
                  今天没有要做的
                </p>
                {nextTodo ? (
                  <p className="mt-1.5 line-clamp-1 text-[12px] text-fg-muted">
                    下一件 · {nextTodo.title}
                    {nextTodo.dueAt ? ` · ${formatDue(nextTodo.dueAt)}` : ''}
                  </p>
                ) : null}
              </>
            )}
          </section>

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
              className="h-11"
              disabled={cancelMutation.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              className="h-11"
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
    </div>
  );
}
