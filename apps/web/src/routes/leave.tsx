import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarX, Plus, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/Pagination';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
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

/** 每页 10 条：超过就分页，别让长列表一路滚下去 */
const LEAVE_PAGE_SIZE = 10;
/** 一次向服务端取的条数（后端上限 200） */
const LEAVE_FETCH_SIZE = 200;

interface ActionInput {
  row: LeaveRow;
  action: LeaveActionKey;
  note?: string;
}

/** 受保护路由：请假 `/leave` */
export function LeavePage() {
  const classCode = useClassCode();
  const { user, canManage, hasRole, platform } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();

  const [formOpen, setFormOpen] = useState(false);
  const [tab, setTab] = useState<LeaveTabValue>('all');

  /** 班长/平台：能终审、能代撤；班委：只能初审 */
  const isLeader = Boolean(canManage || platform);
  const isOfficer = isLeader || hasRole(['class_officer', 'class_admin']);

  const viewer: LeaveViewer = useMemo(
    () => ({ sno: user?.sno ?? null, isOfficer, isLeader }),
    [user?.sno, isOfficer, isLeader],
  );

  /**
   * 逐页拉全量再前端分页签：
   * 「待审批」页签要同时覆盖 pending 与 officer_approved（后端 status 只能传单值），
   * 计数也来自同一批数据。只取第一页会在总量超过一页时静默丢掉旧单、算错徽标，
   * 所以按 total 继续往后取完。
   */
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
    const bucket: Record<LeaveTabValue, number> = { all: allRows.length, pending: 0, approved: 0, rejected: 0 };
    for (const row of allRows) {
      if (row.status === 'pending' || row.status === 'officer_approved') bucket.pending += 1;
      else if (row.status === 'approved') bucket.approved += 1;
      else if (row.status === 'rejected') bucket.rejected += 1;
    }
    return bucket;
  }, [allRows]);

  /** 学生没有页签（只看自己）；班委/班长按页签过滤 */
  const rows = useMemo(
    () => (isOfficer ? allRows.filter((row) => matchLeaveTab(row, tab)) : allRows),
    [allRows, tab, isOfficer],
  );

  /** 每页 10 条；切页签/切班级时回到第 1 页 */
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
        toast.success(copy.done, input.action === 'reject' ? '已通知申请人，流程结束' : '该请假单已失效');
      }
    },
    onError: (error) => toast.error('操作失败', errorMessage(error)),
  });

  const busyId = actionMutation.isPending ? (actionMutation.variables?.row.id ?? null) : null;

  const onAction = (row: LeaveRow, action: LeaveActionKey, note?: string) => {
    actionMutation.mutate({ row, action, note });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        compact
        title="请假"
        description={
          isOfficer
            ? '请假申请与审批：班委初审 → 班长终审，班长可一次走完两签'
            : '请假申请与审批：提交后由班委初审、班长终审，进度都在这里'
        }
        actions={
          <Button
            className="h-11 sm:h-9"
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
          {/* 两签制说明：只在能审批的人面前展开，学生看到的是进度说明 */}
          <Card padding="sm" className="flex items-start gap-2">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
            <div className="min-w-0 text-[12px] leading-relaxed text-fg-muted">
              <p className="text-[13px] font-medium text-fg">
                {isLeader ? '你能终审：班委已批的单子由你定案' : isOfficer ? '你能初审：通过后转班长终审' : '审批进度'}
              </p>
              <p className="mt-0.5">
                待班委审批 → 班委已批（等班长）→ 已准假；驳回或撤销后流程结束。班委不能审批自己的单子；班长自批会标记「自批」留痕。
              </p>
            </div>
          </Card>

          {isOfficer ? (
            /*
              换行而不是横滚（2026-12-09 修）。

              原来是 `overflow-x-auto`：320/360px 上四个页签
              （全部 64 / 待审批 / 已准假 61 / 已驳回 3）总宽约 300px，
              超出卡片内容宽，"已驳回 3" 被切在视口外 —— 看起来像只剩三个筛选项，
              而且没有任何横滚提示，用户不会去划它。

              改成 `flex-wrap`：窄屏自动排成两行，四项都点得到；
              宽屏仍然是一行，观感和以前一致。
              `py-0.5` 给选中 pill 的阴影留 2px 呼吸空间。
            */
            <div className="py-0.5">
              <Tabs
                variant="pill"
                className="flex-wrap [&>button]:h-11 sm:[&>button]:h-9"
                value={tab}
                onChange={(value) => setTab(value as LeaveTabValue)}
                items={LEAVE_TABS.map((item) => ({
                  value: item.value,
                  label: item.label,
                  badge:
                    counts[item.value] > 0 ? (
                      <Badge tone={item.value === 'pending' ? 'warning' : 'neutral'} className="ml-0.5">
                        {counts[item.value]}
                      </Badge>
                    ) : undefined,
                }))}
              />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-fg">
              {isOfficer ? '全班请假记录' : '我的请假记录'}
            </h2>
            <span className="text-[12px] text-fg-muted">
              共 {leavesQuery.data?.total ?? rows.length} 条
            </span>
          </div>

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
              isOfficer && tab === 'pending' ? '没有待审批的请假单' : isOfficer ? '这个筛选下没有记录' : '还没有请假记录'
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
    </div>
  );
}
