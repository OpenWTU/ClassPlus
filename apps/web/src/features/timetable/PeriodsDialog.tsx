import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Clock, Minus, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { timetableApi } from './api';
import { timetableKeys } from './keys';
import type { PeriodTime } from './types';

export interface PeriodsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  /** 现有节次时间（来自 GET /timetable 的 periods） */
  periods: PeriodTime[];
  /** 至少补齐到多少节（课表实际用到的节数） */
  minPeriods: number;
  onSaved?: () => void;
}

const DEFAULT_TIMES = [
  ['08:00', '08:45'],
  ['08:55', '09:40'],
  ['10:00', '10:45'],
  ['10:55', '11:40'],
  ['14:00', '14:45'],
  ['14:55', '15:40'],
  ['16:00', '16:45'],
  ['16:55', '17:40'],
  ['19:00', '19:45'],
  ['19:55', '20:40'],
  ['20:50', '21:35'],
  ['21:45', '22:30'],
] as const;

function buildRows(periods: PeriodTime[], minPeriods: number): PeriodTime[] {
  const count = Math.max(minPeriods, periods.length, 10);
  return Array.from({ length: count }, (_, index) => {
    const period = index + 1;
    const existing = periods.find((item) => item.period === period);
    const fallback = DEFAULT_TIMES[index] ?? ['', ''];
    return {
      period,
      startTime: existing?.startTime || fallback[0],
      endTime: existing?.endTime || fallback[1],
    };
  });
}

/** 管理节次时间（批量覆盖 `PUT /timetable/periods`），班委及以上 */
export function PeriodsDialog({
  open,
  onOpenChange,
  classCode,
  periods,
  minPeriods,
  onSaved,
}: PeriodsDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<PeriodTime[]>(() => buildRows(periods, minPeriods));
  const [error, setError] = useState<string | null>(null);
  /** 用户动过表单后，后台刷新带来的新 periods 数组不再覆盖正在编辑的值 */
  const editedRef = useRef(false);

  useEffect(() => {
    if (!open) {
      editedRef.current = false;
      return;
    }
    if (editedRef.current) return;
    setRows(buildRows(periods, minPeriods));
    setError(null);
  }, [open, periods, minPeriods]);

  const mutation = useMutation({
    mutationFn: async () => {
      for (const row of rows) {
        if (!row.startTime || !row.endTime) {
          setError(`第 ${row.period} 节的时间没填完`);
          throw new Error('invalid');
        }
        if (row.startTime >= row.endTime) {
          setError(`第 ${row.period} 节的结束时间必须晚于开始时间`);
          throw new Error('invalid');
        }
      }
      setError(null);
      // 末尾的空行（没填时间）不提交
      const payload = rows
        .filter((row) => row.startTime && row.endTime)
        .map((row) => ({ period: row.period, startTime: row.startTime, endTime: row.endTime }));
      return timetableApi.savePeriods({ periods: payload }, classCode ?? undefined);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: timetableKeys.all(classCode) });
      toast.success('节次时间已保存');
      onOpenChange(false);
      onSaved?.();
    },
    onError: (err) => {
      if (err instanceof Error && err.message === 'invalid') return;
      toast.error(errorMessage(err));
    },
  });

  const update = (period: number, patch: Partial<PeriodTime>) => {
    editedRef.current = true;
    setRows((prev) => prev.map((row) => (row.period === period ? { ...row, ...patch } : row)));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && mutation.isPending) return;
        onOpenChange(next);
      }}
      size="md"
      dismissible={!mutation.isPending}
      title="节次时间"
      description="课表网格左侧的时间、以及「第几节」对应的上下课时间都取自这里"
      footer={
        <>
          <Button variant="outline" disabled={mutation.isPending} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button loading={mutation.isPending} onClick={() => mutation.mutate()}>
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        {rows.map((row) => (
          <div key={row.period} className="flex items-center gap-2">
            <span className="w-14 shrink-0 text-[12px] font-medium text-fg-muted">
              第 {row.period} 节
            </span>
            <input
              type="time"
              value={row.startTime}
              aria-label={`第 ${row.period} 节开始时间`}
              onChange={(event) => update(row.period, { startTime: event.target.value })}
              className="h-9 flex-1 rounded-[10px] border border-border bg-surface px-2 text-[13px] text-fg tabular-nums focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25"
            />
            <span className="text-fg-subtle" aria-hidden>
              –
            </span>
            <input
              type="time"
              value={row.endTime}
              aria-label={`第 ${row.period} 节结束时间`}
              onChange={(event) => update(row.period, { endTime: event.target.value })}
              className="h-9 flex-1 rounded-[10px] border border-border bg-surface px-2 text-[13px] text-fg tabular-nums focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25"
            />
          </div>
        ))}

        {error ? (
          <p className="flex items-center gap-1.5 rounded-[8px] bg-danger-soft px-2 py-1.5 text-[12px] text-danger">
            <Clock className="size-3.5 shrink-0" aria-hidden />
            {error}
          </p>
        ) : null}

        <div className="flex items-center gap-2 pt-1">
          <Button
            variant="outline"
            size="sm"
            leftIcon={<Plus className="size-3.5" />}
            disabled={rows.length >= 14}
            onClick={() => {
              editedRef.current = true;
              setRows((prev) => [
                ...prev,
                {
                  period: prev.length + 1,
                  startTime: DEFAULT_TIMES[prev.length]?.[0] ?? '',
                  endTime: DEFAULT_TIMES[prev.length]?.[1] ?? '',
                },
              ]);
            }}
          >
            加一节
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<Minus className="size-3.5" />}
            disabled={rows.length <= 1}
            onClick={() => {
              editedRef.current = true;
              setRows((prev) => prev.slice(0, -1));
            }}
          >
            减一节
          </Button>
          <span className={cn('ml-auto text-[11px] text-fg-subtle')}>共 {rows.length} 节</span>
        </div>
      </div>
    </Dialog>
  );
}
