import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Gavel } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { ApiError, errorMessage } from '@/lib/api';
import { checkinApi } from './api';
import { checkinKeys } from './keys';
import { CHECKIN_STATUS_META, CHECKIN_STATUS_OPTIONS } from './meta';
import { overrideStatusFormSchema } from './schemas';
import type { AttendanceRow, CheckinStatus } from './types';

export interface OverrideStatusDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activityId: string;
  row: AttendanceRow | null;
}

/**
 * 改判（契约 A1）：`PATCH /activities/:id/checkins/:rid`。
 *
 * 只改 status / remark，**不改** checkedAt / method / operatorSno。
 * 与「代签 / 补录」（`POST .../checkin/manual`，写入当前时间并把方式改成
 * manual）是两件事，所以单独一个对话框，不能拿 ManualMarkDialog 顶替。
 */
export function OverrideStatusDialog({
  open,
  onOpenChange,
  activityId,
  row,
}: OverrideStatusDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<CheckinStatus>('present');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !row) return;
    setStatus(row.status);
    setNote('');
    setError(null);
  }, [open, row]);

  const mutation = useMutation({
    mutationFn: () => {
      if (!row?.recordId) throw new Error('missing-record');
      const parsed = overrideStatusFormSchema.safeParse({
        status,
        note: note.trim() || undefined,
      });
      if (!parsed.success) throw new Error('invalid');
      return checkinApi.overrideStatus(activityId, row.recordId, {
        status: parsed.data.status,
        note: parsed.data.note,
      });
    },
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: checkinKeys.attendance(activityId) });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(activityId), exact: true });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.risks(activityId) });
      toast.success('已改判', `${data.displayName ?? row?.name ?? ''} · ${data.statusLabel ?? ''}`);
      onOpenChange(false);
    },
    onError: (err) => {
      if (err instanceof Error && err.message === 'missing-record') {
        toast.error('这条记录没有签到 ID，无法改判');
        return;
      }
      if (err instanceof Error && err.message === 'invalid') {
        setError('请检查填写内容');
        return;
      }
      if (err instanceof ApiError && err.code === 'self_review') {
        toast.error('不能改判自己的记录', '请找其他班委处理这一条。');
        return;
      }
      toast.error(errorMessage(err));
    },
  });

  const handleSubmit = () => {
    const parsed = overrideStatusFormSchema.safeParse({
      status,
      note: note.trim() || undefined,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '请检查填写内容');
      return;
    }
    setError(null);
    mutation.mutate();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="改判签到状态"
      description="只改判定，不改签到时间、方式与定位留痕"
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            取消
          </Button>
          <Button
            loading={mutation.isPending}
            leftIcon={<Gavel className="size-4" />}
            onClick={handleSubmit}
          >
            保存改判
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2 rounded-card border border-border bg-surface-2 px-3 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-fg">{row?.name ?? '—'}</p>
            <p className="font-mono text-[12px] text-fg-muted">{row?.personSno ?? '—'}</p>
          </div>
          <Badge tone={CHECKIN_STATUS_META[row?.status ?? 'absent']?.tone ?? 'neutral'}>
            当前：{row?.statusLabel ?? '—'}
          </Badge>
        </div>

        <Field label="改为" required error={error ?? undefined}>
          <Select
            value={status}
            onChange={(event) => setStatus(event.target.value as CheckinStatus)}
            options={CHECKIN_STATUS_OPTIONS}
            invalid={Boolean(error)}
          />
        </Field>

        <Field label="改判说明" hint="只记入审计日志，不会覆盖原有的签到备注">
          <Input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="可选，例如：现场确认该同学在场"
            maxLength={200}
          />
        </Field>
      </div>
    </Dialog>
  );
}
