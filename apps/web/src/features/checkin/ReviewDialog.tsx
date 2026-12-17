import { Ban, CircleSlash } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { CHECKIN_STATUS_META } from './meta';
import type { AttendanceRow } from './types';

export type NoteDecision = 'reject' | 'revoke';

export interface ReviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  decision: NoteDecision;
  row: AttendanceRow | null;
  submitting?: boolean;
  onConfirm: (note: string) => void;
}

const COPY: Record<
  NoteDecision,
  { title: string; description: string; confirm: string; presets: string[] }
> = {
  reject: {
    title: '驳回这条签到？',
    description: '驳回后该记录不再计入出勤（回到缺勤），但记录不删除，可随时「恢复」',
    confirm: '确认驳回',
    presets: ['定位异常', '非本人签到', '时间与现场不符', '代签未报备'],
  },
  revoke: {
    title: '作废这次打卡？',
    description: '作废后该人回到缺勤，记录保留（灰标），可随时「恢复」',
    confirm: '确认作废',
    presets: ['围栏外打卡', '设备异常', '重复打卡', '班委裁定'],
  },
};

/**
 * 驳回 / 作废的备注对话框。
 *
 * 这两个动作会改变出勤统计口径，必须留下理由（写进 `reviewNote` 与审计日志）；
 * 备注上限 200 字，与后端 `checkinReviewSchema` 对齐。
 */
export function ReviewDialog({
  open,
  onOpenChange,
  decision,
  row,
  submitting = false,
  onConfirm,
}: ReviewDialogProps) {
  const [note, setNote] = useState('');
  const copy = COPY[decision];

  useEffect(() => {
    if (!open) return;
    setNote(row?.reviewNote ?? '');
  }, [open, row]);

  const trimmed = note.trim();

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={copy.title}
      description={copy.description}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button
            variant="danger"
            loading={submitting}
            leftIcon={decision === 'revoke' ? <Ban className="size-4" /> : <CircleSlash className="size-4" />}
            onClick={() => onConfirm(trimmed)}
          >
            {copy.confirm}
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

        <Field label="原因" hint="会写进审批备注与审计日志，学生可在明细里看到">
          <Textarea
            value={note}
            onChange={(event) => setNote(event.target.value.slice(0, 200))}
            placeholder="例如：定位偏移过大，现场同学确认未到"
            rows={3}
            maxLength={200}
          />
        </Field>

        <div className="flex flex-wrap gap-1.5">
          {copy.presets.map((preset) => (
            <button
              key={preset}
              type="button"
              className="h-11 rounded-full border border-border bg-surface px-3 text-[12px] text-fg-muted transition-colors hover:border-border-strong hover:text-fg sm:h-8"
              onClick={() => setNote(preset)}
            >
              {preset}
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
