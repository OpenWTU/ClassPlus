import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarCog, Info } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { parseDateOnly } from './meta';
import { timetableApi } from './api';
import { timetableKeys } from './keys';

export interface TermDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  /** 当前学期起始日（`GET /timetable` 的 `termStart`）；没配过是 null */
  termStart?: string | null;
  /** 当前教学周，用来演示「改完会平移到第几周」 */
  currentWeek?: number | null;
  onSaved?: () => void;
}

const ISO_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** 两个 `YYYY-MM-DD` 相差几天（正数 = 新日期更晚） */
function diffDays(next: string, prev: string): number | null {
  const a = parseDateOnly(next);
  const b = parseDateOnly(prev);
  if (!a || !b) return null;
  return Math.round((a.getTime() - b.getTime()) / 86_400_000);
}

/**
 * 学期设置（`PUT /timetable/term`，class_officer）。
 *
 * 后端入参只有 `startDate`（`YYYY-MM-DD`，没有学期名称）：
 * 学期起点落在 `app_meta` 的 `timetable:term:<classCode>`，
 * 教学周一律按 `week = floor((date - startDate) / 7) + 1` 现算。
 * 所以改起始日 ≠ 改课表：已排的课程、节次时间、调停课一条都不动，
 * 只是「第几周」这一层编号整体平移 —— 这一点必须写在界面上，否则没人敢点。
 */
export function TermDialog({
  open,
  onOpenChange,
  classCode,
  termStart,
  currentWeek,
  onSaved,
}: TermDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [startDate, setStartDate] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setStartDate(termStart ?? '');
    setError(null);
  }, [open, termStart]);

  const delta = termStart && startDate ? diffDays(startDate, termStart) : null;

  const mutation = useMutation({
    mutationFn: async () => {
      const value = startDate.trim();
      if (!value) {
        setError('请选择学期起始日');
        throw new Error('invalid');
      }
      if (!ISO_DATE_RE.test(value)) {
        setError('日期格式应为 YYYY-MM-DD');
        throw new Error('invalid');
      }
      setError(null);
      return timetableApi.updateTerm({ startDate: value }, classCode ?? undefined);
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: timetableKeys.all(classCode) });
      toast.success(
        '学期起始日已保存',
        result?.startDate
          ? `${result.startDate} 起算，教学周已按新起点重算（课程都还在）`
          : undefined,
      );
      onOpenChange(false);
      onSaved?.();
    },
    onError: (err) => {
      if (err instanceof Error && err.message === 'invalid') return;
      toast.error(errorMessage(err));
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && mutation.isPending) return;
        onOpenChange(next);
      }}
      size="sm"
      dismissible={!mutation.isPending}
      title="学期设置"
      description="第一条教学周的周一（或学期正式起始日）；教学周次都以它为起点算"
      footer={
        <>
          <Button
            variant="outline"
            disabled={mutation.isPending}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            loading={mutation.isPending}
            leftIcon={<CalendarCog className="size-4" />}
            onClick={() => mutation.mutate()}
          >
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field
          label="学期起始日"
          required
          error={error ?? undefined}
          htmlFor="term-start"
          hint={startDate ? undefined : '没设过学期起点时，课表只能退化成「本周」，算不出第几周'}
        >
          <Input
            id="term-start"
            type="date"
            value={startDate}
            invalid={Boolean(error)}
            onChange={(event) => {
              setStartDate(event.target.value);
              setError(null);
            }}
          />
        </Field>

        <div
          className={cn(
            'flex items-start gap-2 rounded-[10px] border px-3 py-2.5',
            'border-border bg-surface-2',
          )}
        >
          <Info className="mt-0.5 size-3.5 shrink-0 text-fg-muted" aria-hidden />
          <p className="text-[12px] leading-relaxed text-fg-muted">
            改了起始日，<span className="font-medium text-fg">教学周次会整体平移</span>
            ，<span className="font-medium text-fg">已排的课不会丢</span>
            ——课程、节次时间、调课/停课记录都按原样保留，只是「第几周」的编号跟着变。
          </p>
        </div>

        {termStart ? (
          <p className="text-[12px] text-fg-subtle">
            当前起点 {termStart}
            {typeof currentWeek === 'number' ? ` · 今天是第 ${currentWeek} 周` : ''}
            {delta !== null && delta !== 0
              ? ` · 改后整体${delta > 0 ? '后移' : '前移'} ${Math.abs(delta)} 天`
              : ''}
          </p>
        ) : null}

        <p className="text-[11px] leading-relaxed text-fg-subtle">
          起始日之前或第一周之内都算第 1 周；单双周课程、周次范围（第 1–16 周）会按新起点重新过滤，
          所以改完记得扫一眼有没有课被周次过滤掉了。
        </p>
      </div>
    </Dialog>
  );
}
