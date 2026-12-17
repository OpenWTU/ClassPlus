import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, RefreshCw, UserPlus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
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

/**
 * 班委视角的报名明细：
 *  - 明细按后端顺序（status ASC, waitSeq ASC, createdAt ASC）→ 候补队列天然有序；
 *  - 「通过」只对 pending 开放，「拒绝」对 pending/confirmed/waitlist 开放（与后端一致）；
 *  - 代报走同一个 `register` 接口带 `sno`，后端会校验班委权限并绕过活动时间窗。
 */
export function RegistrationsDialog({ open, onOpenChange, group, activityId }: RegistrationsDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const [proxySno, setProxySno] = useState('');
  const [proxyError, setProxyError] = useState<string | null>(null);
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
    }) =>
      signupApi.review(vars.id, vars.action),
    onSuccess: (data, vars) => {
      refreshAll(vars.groupId, vars.activityId);
      toast.success(vars.action === 'approve' ? '已通过' : '已拒绝', `${data.personName} · ${REG_STATUS_META[data.status]?.label ?? data.status}`);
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

  const items = listQuery.data?.items ?? [];
  const summary = listQuery.data?.group;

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
        ) : isMobile ? (
          <ul className="space-y-2">
            {items.map((row) => (
              <li key={row.id} className="rounded-card border border-border p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium text-fg">{row.personName}</p>
                    <p className="font-mono text-[11px] text-fg-subtle">{row.personSno}</p>
                    <p className="mt-1 text-[11px] text-fg-muted">{formatDateTime(row.createdAt)}</p>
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
            rows={items}
            rowKey={(row) => row.id}
            empty={<EmptyState size="sm" title="还没有人报名" />}
            footer={
              <p className="text-[12px] text-fg-muted">
                共 {items.length} 条 · 候补队列按位次进出，取消已确认的报名会自动转正队首
              </p>
            }
          />
        )}
      </div>
    </Dialog>
  );
}
