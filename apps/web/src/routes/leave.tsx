import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarX, Plus, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Pagination } from '@/components/Pagination';
import {
  Button,
  Card,
  EmptyState,
  FilterBar,
  InlineNotice,
  MetricStrip,
  PageContainer,
  QuickPills,
  useToast,
} from '@/components/ui';
import { LeaveFormDialog } from '@/features/leave/LeaveFormDialog';
import { LeaveList } from '@/features/leave/LeaveList';
import { leaveApi } from '@/features/leave/api';
import { leaveKeys } from '@/features/leave/keys';
import {
  LEAVE_ACTION_COPY,
  LEAVE_STATUS_META,
  LEAVE_TABS,
  matchLeaveTab,
  type LeaveActionKey,
  type LeaveTabValue,
  type LeaveViewer,
} from '@/features/leave/meta';
import type { LeaveRow } from '@/features/leave/types';
import { errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';

const LEAVE_PAGE_SIZE = 10;
const LEAVE_FETCH_SIZE = 200;

interface ActionInput {
  row: LeaveRow;
  action: LeaveActionKey;
  note?: string;
}

/** 受保护路由：请假 `/leave`（全端响应式重构版） */
export function LeavePage() {
  const classCode = useClassCode();
  const { user, canManage, hasRole, platform } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();

  const [formOpen, setFormOpen] = useState(false);
  const [tab, setTab] = useState<LeaveTabValue>('all');

  const isLeader = Boolean(canManage || platform);
  const isOfficer = isLeader || hasRole(['class_officer', 'class_admin']);

  const viewer: LeaveViewer = useMemo(
    () => ({ sno: user?.sno ?? null, isOfficer, isLeader }),
    [user?.sno, isOfficer, isLeader],
  );

  const leavesQuery = useQuery({
    queryKey: leaveKeys.list(classCode),
    queryFn: async () => {
      const first = await leaveApi.list({
        classCode: classCode ?? undefined,
        page: 1,
        size: LEAVE_FETCH_SIZE,
      });
      if (first.items.length >= first.total) return first;
      const items = [...first.items];
      const seen = new Set(items.map((item) => item.id));
      let page = 2;
      while (items.length < first.total) {
        const next = await leaveApi.list({
          classCode: classCode ?? undefined,
          page,
          size: LEAVE_FETCH_SIZE,
        });
        if (next.items.length === 0) break;
        const before = items.length;
        for (const item of next.items) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          items.push(item);
        }
        if (items.length === before) break;
        page += 1;
      }
      return { ...first, items };
    },
    enabled: Boolean(classCode),
  });

  const allRows = useMemo(() => leavesQuery.data?.items ?? [], [leavesQuery.data?.items]);
  const scope = leavesQuery.data?.scope ?? (isOfficer ? 'class' : 'self');

  const counts = useMemo(() => {
    const bucket: Record<LeaveTabValue, number> = {
      all: allRows.length,
      pending: 0,
      approved: 0,
      rejected: 0,
    };
    for (const row of allRows) {
      if (row.status === 'pending' || row.status === 'officer_approved') bucket.pending += 1;
      else if (row.status === 'approved') bucket.approved += 1;
      else if (row.status === 'rejected') bucket.rejected += 1;
    }
    return bucket;
  }, [allRows]);

  const rows = useMemo(
    () => (isOfficer ? allRows.filter((row) => matchLeaveTab(row, tab)) : allRows),
    [allRows, tab, isOfficer],
  );

  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(rows.length / LEAVE_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(
    () => rows.slice((safePage - 1) * LEAVE_PAGE_SIZE, safePage * LEAVE_PAGE_SIZE),
    [rows, safePage],
  );

  useEffect(() => {
    setPage(1);
  }, [tab, classCode]);

  const actionMutation = useMutation({
    mutationFn: (input: ActionInput) => leaveApi.action(input.row.id, input.action, input.note),
    onSuccess: (row, input) => {
      void queryClient.invalidateQueries({ queryKey: leaveKeys.prefix });
      const copy = LEAVE_ACTION_COPY[input.action];
      if (input.action === 'approve') {
        toast.success(
          copy.done,
          row.status === 'officer_approved'
            ? '初审完成：班委已批，等班长终审'
            : row.status === 'approved'
              ? '两签完成，已准假'
              : LEAVE_STATUS_META[row.status].label,
        );
      } else {
        toast.success(
          copy.done,
          input.action === 'reject' ? '已通知申请人，流程结束' : '该请假单已失效',
        );
      }
    },
    onError: (error) => toast.error('操作失败', errorMessage(error)),
  });

  const busyId = actionMutation.isPending ? (actionMutation.variables?.row.id ?? null) : null;

  const onAction = (row: LeaveRow, action: LeaveActionKey, note?: string) => {
    actionMutation.mutate({ row, action, note });
  };

  return (
    <PageContainer>
      <PageHeader
        title="请假"
        description={
          isLeader
            ? '班委初审 → 班长终审两签制；班长可一次走完两签，也可代同学请假'
            : isOfficer
              ? '班委初审 → 班长终审两签制；可代同学批量请假，代请需班长终审'
              : '在线提交请假单，实时查看班委初审与班长终审进度'
        }
        actions={
          <Button
            leftIcon={<Plus className="size-4" />}
            disabled={!classCode}
            onClick={() => setFormOpen(true)}
          >
            申请请假
          </Button>
        }
      />

      {!classCode ? (
        <Card>
          <EmptyState
            icon={<CalendarX className="size-5" />}
            title="还没有加入班级"
            description="请先让班长把你的账号加入班级花名册，才能提交请假。"
          />
        </Card>
      ) : (
        <>
          {isOfficer ? (
            <MetricStrip
              columns={4}
              items={[
                {
                  key: 'all',
                  label: '全部假条',
                  value: counts.all,
                  active: tab === 'all',
                  onClick: () => setTab('all'),
                },
                {
                  key: 'pending',
                  label: '待审批',
                  value: counts.pending,
                  tone: counts.pending > 0 ? 'warning' : 'neutral',
                  hint: counts.pending > 0 ? '需尽快处理' : '已清零',
                  active: tab === 'pending',
                  onClick: () => setTab('pending'),
                },
                {
                  key: 'approved',
                  label: '已准假',
                  value: counts.approved,
                  tone: 'success',
                  active: tab === 'approved',
                  onClick: () => setTab('approved'),
                },
                {
                  key: 'rejected',
                  label: '已驳回',
                  value: counts.rejected,
                  tone: counts.rejected > 0 ? 'danger' : 'neutral',
                  active: tab === 'rejected',
                  onClick: () => setTab('rejected'),
                },
              ]}
            />
          ) : null}

          <InlineNotice
            tone="info"
            title={
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-4 text-brand" aria-hidden />
                {isLeader
                  ? '你有终审权限：班委已批的单子由你定案'
                  : isOfficer
                    ? '你有初审权限：通过后自动流转班长终审'
                    : '两签审批说明'}
              </span>
            }
          >
            待班委审批 → 班委已批（等班长）→ 已准假；驳回或撤销后流程结束。班委不能审批自己的单子；班长自批会标记「自批」留痕。
          </InlineNotice>

          {isOfficer ? (
            <FilterBar
              actions={
                <span className="text-[12px] text-fg-muted">
                  当前共 {rows.length} 条记录
                </span>
              }
            >
              <QuickPills
                aria-label="请假状态筛选"
                value={tab}
                onChange={setTab}
                options={LEAVE_TABS.map((item) => ({
                  value: item.value,
                  label: item.label,
                  count: counts[item.value],
                }))}
              />
            </FilterBar>
          ) : (
            <div className="flex items-center justify-between px-0.5">
              <h2 className="text-[14.5px] font-semibold text-fg">我的请假记录</h2>
              <span className="text-[12px] text-fg-muted">共 {rows.length} 条</span>
            </div>
          )}

          <LeaveList
            rows={pagedRows}
            loading={leavesQuery.isLoading}
            error={leavesQuery.isError ? errorMessage(leavesQuery.error) : null}
            onRetry={() => void leavesQuery.refetch()}
            scope={scope}
            viewer={viewer}
            busyId={busyId}
            onAction={onAction}
            emptyTitle={
              isOfficer && tab === 'pending'
                ? '没有待审批的请假单'
                : isOfficer
                  ? '这个筛选下没有记录'
                  : '还没有请假记录'
            }
            emptyDescription={
              isOfficer
                ? '学生提交后会出现在这里；点「通过」只是初审，班长终审后才生效。'
                : '点右上角「申请请假」提交，提交后进度会显示在这里。'
            }
          />

          {rows.length > LEAVE_PAGE_SIZE ? (
            <Pagination
              page={safePage}
              size={LEAVE_PAGE_SIZE}
              total={rows.length}
              onChange={setPage}
            />
          ) : null}
        </>
      )}

      <LeaveFormDialog open={formOpen} onOpenChange={setFormOpen} classCode={classCode} />
    </PageContainer>
  );
}
