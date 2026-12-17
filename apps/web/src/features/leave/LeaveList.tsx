import { CalendarX, Check, Clock, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { DataTable, type Column } from '@/components/DataTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { ButtonVariant } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useIsMobile } from '@/features/checkin/useIsMobile';
import {
  LEAVE_ACTION_COPY,
  LEAVE_STATUS_META,
  canApproveLeave,
  canCancelLeave,
  canRejectLeave,
  formatDateTime,
  formatRange,
  leaveTrail,
  type LeaveActionKey,
  type LeaveViewer,
} from './meta';
import type { LeaveRow } from './types';

export interface LeaveListProps {
  rows: LeaveRow[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** 后端下发的可见范围：self 只看自己，class 是全班 */
  scope: 'self' | 'class';
  viewer: LeaveViewer;
  /** 正在提交的请假单 id（行内按钮进入 loading） */
  busyId?: string | null;
  onAction: (row: LeaveRow, action: LeaveActionKey, note?: string) => void;
  emptyTitle?: string;
  emptyDescription?: string;
}

interface ActionItem {
  action: LeaveActionKey;
  label: string;
  variant: ButtonVariant;
  icon: ReactNode;
}

/**
 * 按状态 + 身份算出行内按钮：
 *  - `pending`       班委/班长都能看到 [通过][驳回]（班长通过即两签走完）
 *  - `officer_approved` **只有班长**看到 [通过][驳回]（班委看不到，避免误点报 403）
 *  - `pending | officer_approved` 本人或班长看到 [撤销]
 *  - 终态（approved/rejected/cancelled）不出现任何操作
 *  - 自己的单子：班长可自批（留痕「自批」），班委不出现审批位
 */
function actionsFor(row: LeaveRow, viewer: LeaveViewer): ActionItem[] {
  const items: ActionItem[] = [];
  if (canApproveLeave(row, viewer)) {
    items.push({ action: 'approve', label: '通过', variant: 'primary', icon: <Check className="size-3.5" /> });
  }
  if (canRejectLeave(row, viewer)) {
    items.push({ action: 'reject', label: '驳回', variant: 'outline', icon: <X className="size-3.5" /> });
  }
  if (canCancelLeave(row, viewer)) {
    items.push({
      action: 'cancel',
      label: viewer.isLeader && row.personSno !== viewer.sno ? '代撤' : '撤销',
      variant: 'ghost',
      icon: <RotateCcw className="size-3.5" />,
    });
  }
  return items;
}

/** 审批留痕：谁、什么时候、通过还是驳回、备注 */
function LeaveTrail({ row, className }: { row: LeaveRow; className?: string }) {
  const trail = leaveTrail(row);
  if (trail.length === 0) {
    return (
      <p className={className ?? 'text-[12px] text-fg-subtle'}>
        {row.status === 'cancelled' ? '已撤销，无审批留痕' : '还没有审批记录'}
      </p>
    );
  }
  return (
    <ul className={className ?? 'space-y-0.5 text-[12px] text-fg-muted'}>
      {trail.map((item) => (
        <li key={`${item.role}-${item.who}`} className="break-words">
          <span className="text-fg-subtle">{item.role}</span>{' '}
          <span className="font-medium text-fg">{item.who}</span> {item.verb}
          {item.at ? <span className="text-fg-subtle"> · {formatDateTime(item.at)}</span> : null}
          {item.note ? <span className="text-fg-subtle"> · {item.note}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function StatusBadge({ row }: { row: LeaveRow }) {
  const meta = LEAVE_STATUS_META[row.status];
  return (
    <Badge tone={meta.tone} dot title={meta.hint}>
      {meta.label}
    </Badge>
  );
}

/**
 * 请假列表：移动端卡片 / 桌面表格（与 `AttendancePanel` 同一套移动端优先做法）。
 *
 * 审批动作一律先开二次确认对话框（可选备注 ≤255 字），不用 window.confirm：
 * 驳回/撤销会改变状态机走向，必须留痕。
 */
export function LeaveList({
  rows,
  loading = false,
  error = null,
  onRetry,
  scope,
  viewer,
  busyId = null,
  onAction,
  emptyTitle = '没有请假记录',
  emptyDescription,
}: LeaveListProps) {
  const isMobile = useIsMobile();
  const [confirm, setConfirm] = useState<{ row: LeaveRow; action: LeaveActionKey } | null>(null);
  const [note, setNote] = useState('');

  const openConfirm = (row: LeaveRow, action: LeaveActionKey) => {
    setNote('');
    setConfirm({ row, action });
  };

  const closeConfirm = () => setConfirm(null);

  const submitConfirm = () => {
    if (!confirm) return;
    onAction(confirm.row, confirm.action, note);
    setConfirm(null);
  };

  const columns: Column<LeaveRow>[] = [
    ...(scope === 'class'
      ? [
          {
            key: 'person',
            header: '申请人',
            width: '150px',
            cell: (row: LeaveRow) => (
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-fg">{row.personName}</p>
                <p className="truncate font-mono text-[11px] text-fg-subtle">{row.personSno}</p>
              </div>
            ),
          } satisfies Column<LeaveRow>,
        ]
      : []),
    {
      key: 'range',
      header: '请假时段',
      width: '170px',
      cell: (row) => (
        <span className="whitespace-nowrap text-[13px] text-fg">{formatRange(row.startAt, row.endAt)}</span>
      ),
    },
    {
      key: 'reason',
      header: '事由',
      cell: (row) => (
        <p className="max-w-[22rem] break-words text-[13px] text-fg-muted">{row.reason?.trim() || '—'}</p>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: '104px',
      cell: (row) => <StatusBadge row={row} />,
    },
    {
      key: 'trail',
      header: '审批留痕',
      width: '210px',
      hideBelow: 'lg',
      cell: (row) => <LeaveTrail row={row} />,
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      width: '210px',
      cell: (row) => {
        const items = actionsFor(row, viewer);
        if (items.length === 0) return <span className="text-[12px] text-fg-subtle">—</span>;
        return (
          <div className="flex flex-wrap items-center justify-end gap-1">
            {items.map((item) => (
              <Button
                key={item.action}
                size="sm"
                variant={item.variant}
                className="h-11 sm:h-8"
                leftIcon={item.icon}
                loading={busyId === row.id}
                onClick={() => openConfirm(row, item.action)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        );
      },
    },
  ];

  return (
    <section className="space-y-3">
      {isMobile ? (
        loading ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, index) => (
              <Card key={index} padding="sm" className="space-y-2">
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-3 w-full" />
              </Card>
            ))}
          </div>
        ) : error ? (
          <Card className="flex flex-col items-center gap-2 py-8 text-center">
            <p className="text-[13px] font-medium text-fg">请假记录加载失败</p>
            <p className="max-w-sm text-[12px] text-fg-muted">{error}</p>
            {onRetry ? (
              <Button variant="outline" size="sm" onClick={onRetry}>
                重试
              </Button>
            ) : null}
          </Card>
        ) : rows.length === 0 ? (
          <Card>
            <EmptyState
              icon={<CalendarX className="size-5" />}
              title={emptyTitle}
              description={emptyDescription}
            />
          </Card>
        ) : (
          <ul className="space-y-2">
            {rows.map((row) => {
              const items = actionsFor(row, viewer);
              return (
                <li key={row.id}>
                  <Card padding="sm" className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        {scope === 'class' ? (
                          <p className="flex flex-wrap items-baseline gap-1.5">
                            <span className="truncate text-[13px] font-medium text-fg">{row.personName}</span>
                            <span className="font-mono text-[11px] text-fg-subtle">{row.personSno}</span>
                          </p>
                        ) : null}
                        <p className="mt-0.5 flex items-center gap-1 text-[12px] text-fg-muted">
                          <Clock className="size-3.5 shrink-0" aria-hidden />
                          <span className="min-w-0 break-words">{formatRange(row.startAt, row.endAt)}</span>
                        </p>
                      </div>
                      <StatusBadge row={row} />
                    </div>

                    {row.reason?.trim() ? (
                      <p className="rounded-[8px] bg-surface-2 px-2.5 py-2 text-[12px] leading-relaxed text-fg-muted break-words">
                        {row.reason}
                      </p>
                    ) : null}

                    <LeaveTrail row={row} />

                    {items.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {items.map((item) => (
                          <Button
                            key={item.action}
                            size="sm"
                            variant={item.variant}
                            className="h-11 flex-1"
                            leftIcon={item.icon}
                            loading={busyId === row.id}
                            onClick={() => openConfirm(row, item.action)}
                          >
                            {item.label}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </Card>
                </li>
              );
            })}
          </ul>
        )
      ) : (
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          loading={loading}
          error={error}
          onRetry={onRetry}
          dense
          empty={
            <EmptyState
              icon={<CalendarX className="size-5" />}
              title={emptyTitle}
              description={emptyDescription}
            />
          }
        />
      )}

      <Dialog
        open={Boolean(confirm)}
        onOpenChange={(open) => {
          if (!open) closeConfirm();
        }}
        title={confirm ? LEAVE_ACTION_COPY[confirm.action].title : ''}
        description={
          confirm?.action === 'approve'
            ? confirm.row.status === 'officer_approved'
              ? '班长终审通过后即刻生效，不会计入缺勤'
              : viewer.isLeader
                ? '你是班长：这次通过会一次走完两签'
                : '你的通过只是初审，还需要班长终审'
            : confirm?.action === 'reject'
              ? '驳回后流程结束，该请假单不再生效；如有异议需重新提交'
              : '撤销后流程结束，需要请假请重新提交'
        }
        dismissible={false}
        footer={
          <>
            <Button variant="ghost" onClick={closeConfirm}>
              取消
            </Button>
            <Button
              variant={confirm && LEAVE_ACTION_COPY[confirm.action].danger ? 'danger' : 'primary'}
              onClick={submitConfirm}
            >
              {confirm ? LEAVE_ACTION_COPY[confirm.action].confirm : '确认'}
            </Button>
          </>
        }
      >
        {confirm ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border bg-surface-2 px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-fg">{confirm.row.personName}</p>
                <p className="text-[12px] text-fg-muted">{formatRange(confirm.row.startAt, confirm.row.endAt)}</p>
              </div>
              <StatusBadge row={confirm.row} />
            </div>
            <Field label="备注" hint="可选，≤255 字；会写进请假单，申请人能看到">
              <Textarea
                value={note}
                rows={3}
                maxLength={255}
                onChange={(event) => setNote(event.currentTarget.value)}
                placeholder={confirm.action === 'reject' ? '例如：时段与课程冲突，请补充说明' : '例如：已电话确认家长知情'}
              />
            </Field>
          </div>
        ) : null}
      </Dialog>
    </section>
  );
}
