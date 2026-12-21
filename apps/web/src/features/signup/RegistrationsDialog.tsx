import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, RefreshCw, Search, UserPlus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DataTable, type Column } from '@/components/DataTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { SNO_RE } from '@/lib/schemas';
import { useIsMobile } from '@/features/checkin/useIsMobile';
import { signupApi } from './api';
import { signupKeys } from './keys';
import { REG_STATUS_META, REVIEWABLE_APPROVE, REVIEWABLE_REJECT, formatDateTime } from './meta';
import type { GroupRow, RegistrationRow } from './types';

export interface RegistrationsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: GroupRow | null;
  activityId: string;
}

type StatusFilter = 'all' | 'pending' | 'confirmed' | 'waitlist';

const STATUS_TABS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '待审' },
  { value: 'confirmed', label: '已确认' },
  { value: 'waitlist', label: '候补' },
];

function csvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * 班委视角的报名明细：
 *  - 明细按后端顺序（status ASC, waitSeq ASC, createdAt ASC）→ 候补队列天然有序；
 *  - 「通过」只对 pending 开放，「拒绝」对 pending/confirmed/waitlist 开放（与后端一致）；
 *  - 代报走同一个 `register` 接口带 `sno`，后端会校验班委权限并绕过活动时间窗；
 *  - 支持按状态筛选、姓名/学号/备注搜索以及一键导出当前名单 CSV。
 */
export function RegistrationsDialog({ open, onOpenChange, group, activityId }: RegistrationsDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const [proxySno, setProxySno] = useState('');
  const [proxyError, setProxyError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [keyword, setKeyword] = useState('');
  /** 连点保护：请求在途时拒绝第二次提交（状态更新前的同一帧也拦住） */
  const reviewInFlight = useRef(false);
  const proxyInFlight = useRef(false);

  const groupId = group?.id ?? '';

  const listQuery = useQuery({
    queryKey: signupKeys.registrations(groupId),
    queryFn: () => signupApi.registrations(groupId),
    enabled: open && Boolean(groupId),
  });

  useEffect(() => {
    if (!open) {
      setProxySno('');
      setProxyError(null);
      setStatusFilter('all');
      setKeyword('');
    }
  }, [open]);

  const refreshAll = (targetGroupId: string, targetActivityId: string) => {
    void queryClient.invalidateQueries({ queryKey: signupKeys.registrations(targetGroupId) });
    void queryClient.invalidateQueries({ queryKey: ['activity', targetActivityId] });
    void queryClient.invalidateQueries({ queryKey: signupKeys.roster(targetActivityId) });
    void queryClient.invalidateQueries({ queryKey: signupKeys.minePrefix });
  };

  const review = useMutation({
    mutationFn: (vars: {
      id: string;
      action: 'approve' | 'reject';
      groupId: string;
      activityId: string;
    }) => signupApi.review(vars.id, vars.action),
    onSuccess: (data, vars) => {
      refreshAll(vars.groupId, vars.activityId);
      toast.success(
        vars.action === 'approve' ? '已通过' : '已拒绝',
        `${data.personName} · ${REG_STATUS_META[data.status]?.label ?? data.status}`,
      );
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const proxyRegister = useMutation({
    mutationFn: (vars: { sno: string; groupId: string; activityId: string }) =>
      signupApi.register(vars.groupId, { sno: vars.sno }),
    onSuccess: (data, vars) => {
      refreshAll(vars.groupId, vars.activityId);
      toast.success('已代报', `${data.personName} · ${REG_STATUS_META[data.status]?.label ?? data.status}`);
      setProxySno('');
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const handleProxy = () => {
    if (proxyInFlight.current) return;
    const value = proxySno.trim();
    if (!SNO_RE.test(value)) {
      setProxyError('学号格式不正确（2–32 位字母或数字）');
      return;
    }
    setProxyError(null);
    proxyInFlight.current = true;
    proxyRegister.mutate(
      { sno: value, groupId, activityId },
      {
        onSettled: () => {
          proxyInFlight.current = false;
        },
      },
    );
  };

  const submitReview = (id: string, action: 'approve' | 'reject') => {
    if (reviewInFlight.current) return;
    reviewInFlight.current = true;
    review.mutate(
      { id, action, groupId, activityId },
      {
        onSettled: () => {
          reviewInFlight.current = false;
        },
      },
    );
  };

  const items = useMemo(() => listQuery.data?.items ?? [], [listQuery.data?.items]);
  const summary = listQuery.data?.group;

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = {
      all: items.length,
      pending: 0,
      confirmed: 0,
      waitlist: 0,
    };
    for (const row of items) {
      if (row.status === 'pending') counts.pending += 1;
      else if (row.status === 'confirmed') counts.confirmed += 1;
      else if (row.status === 'waitlist') counts.waitlist += 1;
    }
    return counts;
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return items.filter((row) => {
      if (statusFilter !== 'all' && row.status !== statusFilter) return false;
      if (!q) return true;
      return (
        row.personName.toLowerCase().includes(q) ||
        row.personSno.toLowerCase().includes(q) ||
        (row.remark ?? '').toLowerCase().includes(q)
      );
    });
  }, [items, statusFilter, keyword]);

  const exportCsv = () => {
    const rows = filteredItems;
    if (rows.length === 0) {
      toast.error('当前没有可导出的报名记录');
      return;
    }
    const header = ['姓名', '学号', '状态', '候补位次', '提交时间', '备注'].map(csvCell).join(',');
    const body = rows.map((row) =>
      [
        row.personName,
        row.personSno,
        REG_STATUS_META[row.status]?.label ?? row.status,
        row.status === 'waitlist' && row.waitSeq ? String(row.waitSeq) : '',
        formatDateTime(row.createdAt),
        row.remark ?? '',
      ]
        .map(csvCell)
        .join(','),
    );
    const blob = new Blob([`\uFEFF${[header, ...body].join('\r\n')}`], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeName = (group?.name || 'signup').replace(/[\\/:*?"<>|]/g, '_');
    a.download = `${safeName}_报名名单.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success('已导出 CSV', `共 ${rows.length} 条记录`);
  };

  const columns: Column<RegistrationRow>[] = [
    {
      key: 'person',
      header: '姓名 / 学号',
      cell: (row) => (
        <div className="min-w-0">
          <p className="truncate text-[13px] font-medium text-fg">{row.personName}</p>
          <p className="font-mono text-[11px] text-fg-subtle">{row.personSno}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: '状态',
      align: 'center',
      cell: (row) => (
        <span className="inline-flex items-center gap-1">
          <Badge tone={REG_STATUS_META[row.status]?.tone ?? 'neutral'} dot>
            {REG_STATUS_META[row.status]?.label ?? row.status}
          </Badge>
          {row.status === 'waitlist' && row.waitSeq ? (
            <span className="text-[11px] text-fg-subtle">#{row.waitSeq}</span>
          ) : null}
        </span>
      ),
    },
    {
      key: 'createdAt',
      header: '提交时间',
      hideBelow: 'md',
      cell: (row) => (
        <span className="tabular-nums text-fg-muted">{formatDateTime(row.createdAt)}</span>
      ),
    },
    {
      key: 'remark',
      header: '备注',
      hideBelow: 'lg',
      cell: (row) => <span className="text-[12px] text-fg-subtle">{row.remark ?? '—'}</span>,
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      width: '140px',
      cell: (row) => {
        const canApprove = REVIEWABLE_APPROVE.includes(row.status);
        const canReject = REVIEWABLE_REJECT.includes(row.status);
        if (!canApprove && !canReject) return <span className="text-[11px] text-fg-subtle">—</span>;
        return (
          <span className="inline-flex items-center gap-1">
            {canApprove ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-11 sm:h-8"
                leftIcon={<Check className="size-3.5" />}
                loading={
                  review.isPending &&
                  review.variables?.id === row.id &&
                  review.variables?.action === 'approve'
                }
                disabled={review.isPending}
                onClick={() => submitReview(row.id, 'approve')}
              >
                通过
              </Button>
            ) : null}
            {canReject ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-11 sm:h-8 text-danger"
                leftIcon={<X className="size-3.5" />}
                loading={
                  review.isPending &&
                  review.variables?.id === row.id &&
                  review.variables?.action === 'reject'
                }
                disabled={review.isPending}
                onClick={() => submitReview(row.id, 'reject')}
              >
                拒绝
              </Button>
            ) : null}
          </span>
        );
      },
    },
  ];

  const hasActiveFilter = statusFilter !== 'all' || Boolean(keyword.trim());

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={group ? `${group.name} · 报名明细` : '报名明细'}
      description={
        summary
          ? `已确认 ${summary.confirmed} / ${summary.capacity} · 候补 ${summary.waitlist} 人${summary.over > 0 ? ` · 超额 ${summary.over}` : ''}`
          : '候补队列按位次排列'
      }
      size="xl"
      footer={
        <>
          <Button
            variant="outline"
            leftIcon={<Download className="size-4" />}
            disabled={filteredItems.length === 0}
            onClick={exportCsv}
          >
            导出 CSV
          </Button>
          <Button
            variant="outline"
            leftIcon={<RefreshCw className="size-4" />}
            loading={listQuery.isFetching}
            onClick={() => void listQuery.refetch()}
          >
            刷新
          </Button>
          <Button onClick={() => onOpenChange(false)}>关闭</Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="rounded-card border border-border bg-surface-2 p-3">
          <Field
            label="代报（班委）"
            hint="填学号直接占用名额；不受活动时间窗限制，M5 组别只走这条通道"
            error={proxyError ?? undefined}
          >
            <div className="flex gap-2">
              <Input
                value={proxySno}
                onChange={(event) => {
                  setProxySno(event.target.value.trim());
                  setProxyError(null);
                }}
                placeholder="学号，例如 2026000101"
                inputMode="numeric"
                autoComplete="off"
                className="h-11 font-mono sm:h-9"
                invalid={Boolean(proxyError)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') handleProxy();
                }}
              />
              <Button
                className="h-11 shrink-0 sm:h-9"
                leftIcon={<UserPlus className="size-4" />}
                loading={proxyRegister.isPending}
                onClick={handleProxy}
              >
                代报
              </Button>
            </div>
          </Field>
        </div>

        {items.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {STATUS_TABS.map((t) => {
                const active = statusFilter === t.value;
                const count = statusCounts[t.value];
                return (
                  <button
                    key={t.value}
                    type="button"
                    onClick={() => setStatusFilter(t.value)}
                    className={cn(
                      'inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-colors',
                      active
                        ? 'border-brand bg-brand text-brand-fg'
                        : 'border-border bg-surface text-fg-muted hover:bg-surface-hover hover:text-fg',
                    )}
                  >
                    <span>{t.label}</span>
                    <span className={cn('tabular-nums text-[11px]', active ? 'opacity-90' : 'text-fg-subtle')}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="relative min-w-[180px] flex-1 sm:max-w-[240px]">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle"
                aria-hidden
              />
              <Input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索姓名、学号或备注…"
                className="h-8 pr-7 pl-8 text-[12.5px]"
                aria-label="筛选报名成员"
              />
              {keyword ? (
                <button
                  type="button"
                  onClick={() => setKeyword('')}
                  aria-label="清空搜索"
                  className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded text-fg-subtle hover:bg-surface-hover hover:text-fg"
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {listQuery.isError ? (
          <div className="rounded-card border border-danger/40 bg-danger-soft px-3 py-6 text-center">
            <p className="text-[13px] font-medium text-fg">明细加载失败</p>
            <p className="mt-1 text-[12px] text-fg-muted">{errorMessage(listQuery.error)}</p>
            <Button variant="outline" size="sm" className="mt-2" onClick={() => void listQuery.refetch()}>
              重试
            </Button>
          </div>
        ) : listQuery.isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-12 w-full rounded-card" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <EmptyState size="sm" title="还没有人报名" description="可以让学生自己报名，或用上面的代报通道加人。" />
        ) : filteredItems.length === 0 ? (
          <EmptyState
            size="sm"
            title="没有匹配的报名记录"
            description="当前筛选条件下没有找到对应成员。"
            action={
              hasActiveFilter ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setStatusFilter('all');
                    setKeyword('');
                  }}
                >
                  重置筛选
                </Button>
              ) : undefined
            }
          />
        ) : isMobile ? (
          <ul className="space-y-2">
            {filteredItems.map((row) => (
              <li key={row.id} className="rounded-card border border-border p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium text-fg">{row.personName}</p>
                    <p className="font-mono text-[11px] text-fg-subtle">{row.personSno}</p>
                    <p className="mt-1 text-[11px] text-fg-muted">{formatDateTime(row.createdAt)}</p>
                    {row.remark ? (
                      <p className="mt-0.5 text-[11px] text-fg-subtle">备注：{row.remark}</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <Badge tone={REG_STATUS_META[row.status]?.tone ?? 'neutral'} dot>
                      {REG_STATUS_META[row.status]?.label ?? row.status}
                      {row.status === 'waitlist' && row.waitSeq ? ` #${row.waitSeq}` : ''}
                    </Badge>
                    <div className={cn('flex items-center gap-1')}>
                      {REVIEWABLE_APPROVE.includes(row.status) ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-11"
                          loading={
                            review.isPending &&
                            review.variables?.id === row.id &&
                            review.variables?.action === 'approve'
                          }
                          disabled={review.isPending}
                          onClick={() => submitReview(row.id, 'approve')}
                        >
                          通过
                        </Button>
                      ) : null}
                      {REVIEWABLE_REJECT.includes(row.status) ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-11 text-danger"
                          loading={
                            review.isPending &&
                            review.variables?.id === row.id &&
                            review.variables?.action === 'reject'
                          }
                          disabled={review.isPending}
                          onClick={() => submitReview(row.id, 'reject')}
                        >
                          拒绝
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <DataTable
            columns={columns}
            rows={filteredItems}
            rowKey={(row) => row.id}
            empty={<EmptyState size="sm" title="还没有人报名" />}
            footer={
              <p className="text-[12px] text-fg-muted">
                {hasActiveFilter ? `匹配 ${filteredItems.length} / 共 ${items.length} 条` : `共 ${items.length} 条`} · 候补队列按位次进出，取消已确认的报名会自动转正队首
              </p>
            }
          />
        )}
      </div>
    </Dialog>
  );
}
