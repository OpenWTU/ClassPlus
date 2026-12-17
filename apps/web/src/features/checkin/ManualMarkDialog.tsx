import { useMutation, useQueryClient } from '@tanstack/react-query';
import { UserCog } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { checkinApi } from './api';
import { checkinKeys } from './keys';
import { CHECKIN_STATUS_META, CHECKIN_STATUS_OPTIONS } from './meta';
import { manualMarkFormSchema } from './schemas';
import type { AttendanceRow, CheckinStatus } from './types';

export interface ManualMarkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activityId: string;
  row: AttendanceRow | null;
  /** 活动是否开了签退：没开就不给「代签退」这个选项 */
  allowCheckout?: boolean;
}

/**
 * 班委代签 / 补录单个学生（`POST /activities/:id/checkin/manual`）。
 * 语义是「替学生写一条记录」：upsert 会**写入当前时间并把方式改成 manual**。
 * 只改判定、不改时间的「改判」走 `PATCH /checkins/:rid`（OverrideStatusDialog）。
 * 默认状态沿用当前记录，别让班委顺手把迟到冲成正常。
 */
export function ManualMarkDialog({
  open,
  onOpenChange,
  activityId,
  row,
  allowCheckout = false,
}: ManualMarkDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  /**
   * 代签方向。原来只能代签到 —— 漏签退的人只能等学生自己补，
   * 而班委在教室里看到「谁走了没扫」才是最快能补的时机。
   */
  const [direction, setDirection] = useState<'in' | 'out'>('in');
  const [status, setStatus] = useState<CheckinStatus>('present');
  const [remark, setRemark] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !row) return;
    // 缺勤的人补签：默认就是「正常」—— 班委点这个按钮的意思就是
    // 「我确认他在场」，那就不该再拿时间戳去推断他迟到。
    setStatus(row.status === 'absent' ? 'present' : row.status);
    setRemark(row.remark ?? '');
    setDirection('in');
    setError(null);
  }, [open, row]);

  const mutation = useMutation({
    mutationFn: () => {
      const parsed = manualMarkFormSchema.safeParse({ status, remark: remark.trim() || undefined });
      if (!parsed.success) throw new Error('invalid');
      if (!row) throw new Error('invalid');
      return checkinApi.manualMark(activityId, {
        sno: row.personSno,
        status: parsed.data.status,
        direction,
        remark: parsed.data.remark,
      });
    },
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: checkinKeys.attendance(activityId) });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(activityId), exact: true });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      toast.success('已代签', `${data.displayName} · ${data.statusLabel}`);
      onOpenChange(false);
    },
    onError: (err) => {
      if (err instanceof Error && err.message === 'invalid') {
        setError('请检查填写内容');
        return;
      }
      toast.error(errorMessage(err));
    },
  });

  const handleSubmit = () => {
    const parsed = manualMarkFormSchema.safeParse({ status, remark: remark.trim() || undefined });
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
      title="代签 / 补录"
      description="写入当前时间并记为班委代签；已存在的记录会被覆盖"
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            取消
          </Button>
          <Button
            loading={mutation.isPending}
            leftIcon={<UserCog className="size-4" />}
            onClick={handleSubmit}
          >
            保存代签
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

        {allowCheckout ? (
          <Field label="登记方向" hint="选「签退」会写一条签退记录；没有签到记录时会被拒绝">
            <Select
              value={direction}
              onChange={(event) => setDirection(event.target.value as 'in' | 'out')}
              options={[
                { value: 'in', label: '签到' },
                { value: 'out', label: '签退' },
              ]}
            />
          </Field>
        ) : null}

        {/* 签退不承载迟到语义，状态恒为「正常」，这一栏对它没有意义 */}
        {direction === 'in' ? (
          <Field label="改为" required error={error ?? undefined}>
            <Select
              value={status}
              onChange={(event) => setStatus(event.target.value as CheckinStatus)}
              options={CHECKIN_STATUS_OPTIONS}
              invalid={Boolean(error)}
            />
          </Field>
        ) : (
          <p className="rounded-card border border-border bg-surface-2 px-3 py-2 text-[12px] text-fg-muted">
            代签退只记「什么时候退的」，不改变签到状态；已有签到记录才能代签退。
          </p>
        )}

        <Field label="备注" hint="会写进导出 Excel 的备注列，例如「补签·病假」">
          <Input
            value={remark}
            onChange={(event) => setRemark(event.target.value)}
            placeholder="可选"
            maxLength={200}
          />
        </Field>
      </div>
    </Dialog>
  );
}
