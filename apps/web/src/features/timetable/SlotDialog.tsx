import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarOff, LocateFixed, MoveRight, Plus, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { locate } from '@/features/checkin/geo';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { timetableApi } from './api';
import { timetableKeys } from './keys';
import {
  COURSE_COLORS,
  DEFAULT_COURSE_COLOR,
  WEEKDAY_LABELS,
  WEEK_PARITY_META,
  courseColorOf,
  formatMonthDay,
  parseDateOnly,
} from './meta';
import type { DayBlock } from './meta';
import type { CreateSlotPayload, ScheduleChange, WeekParity } from './types';

export interface SlotDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  /** 编辑目标；null = 新建 */
  block: DayBlock | null;
  /** 新建时点空白格带过来的位置 */
  preset: { weekday: number; startPeriod: number } | null;
  /** 本周与该课相关的调整（停课/调课），用于展示 + 撤销 */
  slotChanges: ScheduleChange[];
  /** 本周 7 天的日期（调课默认值用） */
  weekDays: { weekday: number; date: string }[];
  maxPeriod: number;
  onSaved: () => void;
}

interface FormState {
  name: string;
  teacher: string;
  location: string;
  fenceLat: string;
  fenceLng: string;
  fenceRadius: string;
  weekday: string;
  startPeriod: string;
  endPeriod: string;
  weekParity: WeekParity;
  weekStart: string;
  weekEnd: string;
  color: string;
  note: string;
}

const EMPTY: FormState = {
  name: '',
  teacher: '',
  location: '',
  fenceLat: '',
  fenceLng: '',
  fenceRadius: '',
  weekday: '1',
  startPeriod: '1',
  endPeriod: '2',
  weekParity: 'all',
  weekStart: '1',
  weekEnd: '20',
  color: DEFAULT_COURSE_COLOR,
  note: '',
};

/**
 * 加课 / 改课 / 删课 + 本周停课调课。
 *
 * 全部在一个对话框里完成（不做弹窗套弹窗）：
 *  - 上半部分：课程表单（新建 / 编辑）；
 *  - 下半部分（仅编辑态）：本周调整 —— 停课、调课、撤销已有调整。
 */
export function SlotDialog({
  open,
  onOpenChange,
  classCode,
  block,
  preset,
  slotChanges,
  weekDays,
  maxPeriod,
  onSaved,
}: SlotDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const isEdit = Boolean(block?.slot);
  /** 调课移入的块：显示在目标日，但它的「本周调整」只能撤销原调课，不能按本视图重新发起 */
  const isMovedIn = block?.mode === 'swapped-in';
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [locating, setLocating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reason, setReason] = useState('');
  const [swapDate, setSwapDate] = useState('');
  const [swapStart, setSwapStart] = useState('1');
  const [swapEnd, setSwapEnd] = useState('2');

  // weekDays 会随周数据刷新变新数组；初始化只用当时的最新值，不能把刷新当成「换了目标」
  const weekDaysRef = useRef(weekDays);
  weekDaysRef.current = weekDays;

  // 打开/切换编辑目标时初始化；周数据后台刷新（如停课成功后的 invalidate）不重置用户正在填的表单
  const initKey = block?.slot
    ? `slot:${block.slot.id}:${block.key}`
    : block
      ? `block:${block.key}`
      : preset
        ? `preset:${preset.weekday}:${preset.startPeriod}`
        : 'none';
  useEffect(() => {
    if (!open) return;
    const days = weekDaysRef.current;
    setErrors({});
    setConfirmDelete(false);
    setReason('');

    if (block?.slot) {
      const slot = block.slot;
      setForm({
        name: slot.name,
        teacher: slot.teacher ?? '',
        location: slot.location ?? '',
        fenceLat: slot.fence ? String(slot.fence.lat) : '',
        fenceLng: slot.fence ? String(slot.fence.lng) : '',
        fenceRadius: slot.fence ? String(slot.fence.radius) : '',
        weekday: String(slot.weekday),
        startPeriod: String(slot.startPeriod),
        endPeriod: String(slot.endPeriod),
        weekParity: (slot.weekParity as WeekParity) ?? 'all',
        weekStart: String(slot.weekStart ?? 1),
        weekEnd: String(slot.weekEnd ?? 20),
        color: courseColorOf(slot),
        note: slot.note ?? '',
      });
      setSwapStart(String(slot.startPeriod));
      setSwapEnd(String(slot.endPeriod));
      const day = days.find((item) => item.weekday === slot.weekday);
      setSwapDate(day?.date ?? '');
    } else if (block) {
      // 调课进来的块（没有原课可编辑）→ 按新建处理
      setForm({
        ...EMPTY,
        name: block.name,
        teacher: block.teacher ?? '',
        location: block.location ?? '',
      fenceLat: '',
      fenceLng: '',
      fenceRadius: '',
        weekday: String(block.slot?.weekday ?? preset?.weekday ?? 1),
        startPeriod: String(block.startPeriod),
        endPeriod: String(block.endPeriod),
        color: courseColorOf(block),
      });
      setSwapDate(days.find((item) => item.weekday === (block.slot?.weekday ?? preset?.weekday ?? 1))?.date ?? '');
    } else if (preset) {
      setForm({
        ...EMPTY,
        weekday: String(preset.weekday),
        startPeriod: String(preset.startPeriod),
        endPeriod: String(Math.min(maxPeriod, preset.startPeriod + 1)),
      });
      const day = days.find((item) => item.weekday === preset.weekday);
      setSwapDate(day?.date ?? '');
      setSwapStart(String(preset.startPeriod));
      setSwapEnd(String(Math.min(maxPeriod, preset.startPeriod + 1)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initKey, maxPeriod]);

  const patch = (next: Partial<FormState>) => setForm((prev) => ({ ...prev, ...next }));

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: timetableKeys.all(classCode) });
  };

  const buildPayload = (): CreateSlotPayload | null => {
    const name = form.name.trim();
    const start = Number(form.startPeriod);
    const end = Number(form.endPeriod);
    const weekday = Number(form.weekday);
    const nextErrors: Record<string, string> = {};
    if (!name) nextErrors.name = '请输入课程名';
    if (name.length > 100) nextErrors.name = '课程名最多 100 字';
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      nextErrors.endPeriod = '结束节次不能早于开始节次';
    }
    if (!Number.isFinite(weekday) || weekday < 1 || weekday > 7) {
      nextErrors.weekday = '请选择正确的星期';
    }
    const weekStart = weekNumberOrNull(form.weekStart);
    const weekEnd = weekNumberOrNull(form.weekEnd);
    if (weekStart === null) nextErrors.weekStart = '开始周必须是 1–30 的整数';
    if (weekEnd === null) nextErrors.weekEnd = '结束周必须是 1–30 的整数';
    else if (weekStart !== null && weekEnd < weekStart) nextErrors.weekEnd = '结束周不能早于开始周';

    // 围栏数字必须真正可解析，不能把 NaN 交给后端（zod 会整单 400）
    const parseFenceNumber = (value: string): number | null | 'invalid' => {
      const text = value.trim();
      if (!text) return null;
      const n = Number(text);
      return Number.isFinite(n) ? n : 'invalid';
    };
    const fenceLat = parseFenceNumber(form.fenceLat);
    const fenceLng = parseFenceNumber(form.fenceLng);
    const fenceRadius = parseFenceNumber(form.fenceRadius);
    if (fenceLat === 'invalid' || (fenceLat !== null && (fenceLat < -90 || fenceLat > 90))) {
      nextErrors.fenceLat = '纬度需为 -90–90 的数字';
    }
    if (fenceLng === 'invalid' || (fenceLng !== null && (fenceLng < -180 || fenceLng > 180))) {
      nextErrors.fenceLng = '经度需为 -180–180 的数字';
    }
    if (fenceRadius === 'invalid' || (fenceRadius !== null && fenceRadius <= 0)) {
      nextErrors.fenceRadius = '围栏半径需为正数（米）';
    }
    // 三个围栏字段要么全空、要么全填；只填一部分会生成不完整的围栏
    const fenceFilled = [fenceLat, fenceLng, fenceRadius].filter((v) => v !== null).length;
    if (fenceFilled > 0 && fenceFilled < 3) {
      nextErrors.fenceRadius = '围栏经纬度与半径需要同时填写';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return null;
    return {
      name,
      // 编辑时清空老师/地点/备注要传 null；传 undefined 会被后端当作「不改」而保留旧值
      teacher: form.teacher.trim() || null,
      location: form.location.trim() || null,
      fenceLat: fenceLat === 'invalid' ? null : fenceLat,
      fenceLng: fenceLng === 'invalid' ? null : fenceLng,
      fenceRadius: fenceRadius === 'invalid' ? null : fenceRadius,
      weekday,
      startPeriod: start,
      endPeriod: end,
      weekParity: form.weekParity,
      weekStart: weekStart ?? 1,
      weekEnd: weekEnd ?? 30,
      color: form.color,
      note: form.note.trim() || null,
    };
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = buildPayload();
      if (!payload) throw new Error('invalid');
      if (isEdit && block?.slot) {
        return timetableApi.updateSlot(block.slot.id, payload, classCode ?? undefined);
      }
      return timetableApi.createSlot(payload, classCode ?? undefined);
    },
    onSuccess: () => {
      invalidate();
      toast.success(isEdit ? '课程已更新' : '课程已添加');
      onOpenChange(false);
      onSaved();
    },
    onError: (error) => {
      if (error instanceof Error && error.message === 'invalid') return;
      toast.error(errorMessage(error));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (!block?.slot) throw new Error('missing');
      return timetableApi.removeSlot(block.slot.id, classCode ?? undefined);
    },
    onSuccess: () => {
      invalidate();
      toast.success('课程已删除');
      onOpenChange(false);
      onSaved();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const changeMutation = useMutation({
    mutationFn: (input: { kind: 'cancel' | 'swap'; reason?: string; toDate?: string; toStart?: number; toEnd?: number }) => {
      if (!block?.slot) throw new Error('missing');
      // 后端要求停课/调课的 date 必须落在该课自己的星期上（400 date_weekday_mismatch）。
      // 源日期取本周模板课的那一天（block.slot.weekday），**不能**用「调到哪天」的输入值 ——
      // 否则用户想调到周三时会变成 source=周三、toDate=周三，原日期课程根本没被调走。
      const date = sourceDateOf(block, weekDays);
      if (!date) throw new Error('当前周没有找到这门课的上课日期');
      // 后端不对 (slotId, date, kind) 去重：同一原课日期重复发起会生成多条调整，
      // 调课重复更会出现两个「调课移入」块。已有同类调整时要求先撤销原记录。
      const sameKindExists = slotChanges.some(
        (change) =>
          change.kind === input.kind && change.date === date && change.slotId === block.slot?.id,
      );
      if (sameKindExists) {
        throw new Error(
          input.kind === 'cancel'
            ? '本周这节课已经停课，如需更改请先撤销原调整'
            : '本周这节课已经调过课，如需更改请先撤销原调整',
        );
      }
      if (input.kind === 'cancel') {
        return timetableApi.createChange(
          {
            date,
            kind: 'cancel',
            slotId: block.slot.id,
            payload: { reason: input.reason?.trim() || '停课' },
          },
          classCode ?? undefined,
        );
      }
      if (!input.toDate) throw new Error('请选择调课日期');
      if ((input.toStart ?? 1) > (input.toEnd ?? 1)) throw new Error('结束节次不能早于开始节次');
      return timetableApi.createChange(
        {
          date,
          kind: 'swap',
          slotId: block.slot.id,
          payload: {
            toDate: input.toDate,
            toStartPeriod: input.toStart,
            toEndPeriod: input.toEnd,
          },
        },
        classCode ?? undefined,
      );
    },
    onSuccess: () => {
      invalidate();
      toast.success('本周调整已保存');
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const undoMutation = useMutation({
    mutationFn: (changeId: string) => timetableApi.removeChange(changeId, classCode ?? undefined),
    onSuccess: () => {
      invalidate();
      toast.success('已撤销该调整');
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const busy =
    saveMutation.isPending ||
    deleteMutation.isPending ||
    changeMutation.isPending ||
    undoMutation.isPending;

  /** 停课/调课的原课程日期（调课移入块用 movedFrom.date；其余按模板课星期在本视图周内定位） */
  const sourceDate = sourceDateOf(block, weekDays);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
      size="lg"
      dismissible={!busy}
      title={isEdit ? '编辑课程' : '添加课程'}
      description={
        isEdit
          ? `${block?.name ?? ''} · ${WEEKDAY_LABELS[Number(form.weekday) - 1] ?? ''} 第 ${form.startPeriod}-${form.endPeriod} 节`
          : '点空白格加课；同班同星期同节次重叠会被后端拒绝'
      }
      footer={
        <>
          {isEdit ? (
            <Button
              variant="ghost"
              className={cn('mr-auto !text-danger hover:!bg-danger-soft')}
              leftIcon={<Trash2 className="size-4" />}
              disabled={busy}
              onClick={() => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  return;
                }
                deleteMutation.mutate();
              }}
            >
              {confirmDelete ? '再点一次确认删除' : '删除'}
            </Button>
          ) : null}
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button loading={saveMutation.isPending} onClick={() => saveMutation.mutate()}>
            {isEdit ? '保存' : '添加'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="课程名" required error={errors.name} htmlFor="slot-name">
            <Input
              id="slot-name"
              value={form.name}
              maxLength={100}
              invalid={Boolean(errors.name)}
              placeholder="例如：高等数学"
              onChange={(event) => patch({ name: event.target.value })}
            />
          </Field>
          <Field label="老师" htmlFor="slot-teacher">
            <Input
              id="slot-teacher"
              value={form.teacher}
              maxLength={64}
              placeholder="例如：王老师"
              onChange={(event) => patch({ teacher: event.target.value })}
            />
          </Field>
        </div>

        <Field label="地点" htmlFor="slot-location">
          <Input
            id="slot-location"
            value={form.location}
            maxLength={100}
            placeholder="例如：三教 301"
            onChange={(event) => patch({ location: event.target.value })}
          />
        </Field>

        <Field
          label="教学楼定位"
          hint="上课前站在教室门口点一下，之后一键发签到就用这个位置；不设则签到不限位置"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              leftIcon={<LocateFixed className="size-3.5" />}
              loading={locating}
              onClick={async () => {
                setLocating(true);
                const result = await locate();
                setLocating(false);
                if (!result.ok) {
                  toast.error(result.failure.title, result.failure.message);
                  return;
                }
                patch({
                  fenceLat: result.point.lat.toFixed(6),
                  fenceLng: result.point.lng.toFixed(6),
                  fenceRadius: form.fenceRadius || '150',
                });
                toast.success('已记录当前位置');
              }}
            >
              {form.fenceLat ? '重新记录' : '记录当前位置'}
            </Button>
            {form.fenceLat ? (
              <>
                <span className="text-[11px] tabular-nums text-fg-muted">
                  {Number(form.fenceLat).toFixed(5)}, {Number(form.fenceLng).toFixed(5)}
                </span>
                <Input
                  className="w-20"
                  value={form.fenceRadius}
                  inputMode="numeric"
                  placeholder="150"
                  aria-label="围栏半径（米）"
                  onChange={(event) => patch({ fenceRadius: event.target.value.replace(/[^0-9]/g, '') })}
                />
                <span className="text-[11px] text-fg-subtle">米</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => patch({ fenceLat: '', fenceLng: '', fenceRadius: '' })}
                >
                  清除
                </Button>
              </>
            ) : null}
          </div>
        </Field>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="星期" htmlFor="slot-weekday">
            <Select
              id="slot-weekday"
              value={form.weekday}
              options={WEEKDAY_LABELS.map((label, index) => ({
                value: String(index + 1),
                label,
              }))}
              onChange={(event) => patch({ weekday: event.target.value })}
            />
          </Field>
          <Field label="开始节次" htmlFor="slot-start">
            <Select
              id="slot-start"
              value={form.startPeriod}
              options={periodOptions(maxPeriod)}
              onChange={(event) => {
                const start = event.target.value;
                patch({
                  startPeriod: start,
                  endPeriod: Number(form.endPeriod) < Number(start) ? start : form.endPeriod,
                });
              }}
            />
          </Field>
          <Field label="结束节次" error={errors.endPeriod} htmlFor="slot-end">
            <Select
              id="slot-end"
              value={form.endPeriod}
              invalid={Boolean(errors.endPeriod)}
              options={periodOptions(maxPeriod)}
              onChange={(event) => patch({ endPeriod: event.target.value })}
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="周次" htmlFor="slot-parity">
            <Select
              id="slot-parity"
              value={form.weekParity}
              options={[
                { value: 'all', label: WEEK_PARITY_META.all!.label },
                { value: 'odd', label: WEEK_PARITY_META.odd!.label },
                { value: 'even', label: WEEK_PARITY_META.even!.label },
              ]}
              onChange={(event) => patch({ weekParity: event.target.value as WeekParity })}
            />
          </Field>
          <Field label="起始周" htmlFor="slot-week-start">
            <Input
              id="slot-week-start"
              type="number"
              min={1}
              max={30}
              value={form.weekStart}
              onChange={(event) => patch({ weekStart: event.target.value })}
            />
          </Field>
          <Field label="结束周" error={errors.weekEnd} htmlFor="slot-week-end">
            <Input
              id="slot-week-end"
              type="number"
              min={1}
              max={30}
              invalid={Boolean(errors.weekEnd)}
              value={form.weekEnd}
              onChange={(event) => patch({ weekEnd: event.target.value })}
            />
          </Field>
        </div>

        <Field label="颜色" hint="块内文字跟随主题，颜色只用于背景与左侧竖条">
          <div className="flex flex-wrap gap-1.5">
            {COURSE_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`选择颜色 ${color}`}
                aria-pressed={form.color === color}
                onClick={() => patch({ color })}
                className={cn(
                  'size-8 rounded-[8px] ring-offset-2 ring-offset-surface transition-transform',
                  form.color === color ? 'ring-2 ring-brand' : 'hover:scale-105',
                )}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
        </Field>

        <Field label="备注" htmlFor="slot-note">
          <Textarea
            id="slot-note"
            rows={2}
            value={form.note}
            placeholder="例如：带电脑、单周实验课"
            onChange={(event) => patch({ note: event.target.value })}
          />
        </Field>

        {isEdit ? (
          <section className="space-y-2.5 rounded-card border border-border bg-surface-2 p-3">
            <header className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-medium text-fg">本周调整（停课 / 调课）</h3>
              <Badge tone="outline">{sourceDate ? `原课 ${formatMonthDay(sourceDate)}` : '本周'}</Badge>
            </header>

            {slotChanges.length > 0 ? (
              <ul className="space-y-1.5">
                {slotChanges.map((change) => (
                  <li
                    key={change.id}
                    className="flex items-center justify-between gap-2 rounded-[8px] border border-border bg-surface px-2.5 py-1.5"
                  >
                    <span className="min-w-0 text-[12px] text-fg">
                      {change.kind === 'cancel' ? (
                        <span className="inline-flex items-center gap-1">
                          <CalendarOff className="size-3.5 text-fg-muted" aria-hidden />
                          停课
                          {typeof change.payload?.reason === 'string' && change.payload.reason
                            ? `：${change.payload.reason}`
                            : ''}
                        </span>
                      ) : change.kind === 'swap' ? (
                        <span className="inline-flex items-center gap-1">
                          <MoveRight className="size-3.5 text-fg-muted" aria-hidden />
                          调课至 {String(change.payload?.toDate ?? '—')}
                        </span>
                      ) : (
                        <span>补课</span>
                      )}
                      <span className="ml-1 text-[11px] text-fg-subtle">{formatMonthDay(change.date)}</span>
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      leftIcon={<Undo2 className="size-3.5" />}
                      onClick={() => undoMutation.mutate(change.id)}
                    >
                      撤销
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[12px] text-fg-subtle">本周这节课没有调整。</p>
            )}

            {isMovedIn ? (
              <p className="border-t border-border pt-2.5 text-[11px] text-fg-subtle">
                这节课是调课移入的（原课
                {sourceDate ? ` ${formatMonthDay(sourceDate)}` : ''}）。要停课或再调课，请撤销上面的调课，
                或到原日期所在周的课程上操作。
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-end gap-2 border-t border-border pt-2.5">
                  <Field label="停课原因" htmlFor="slot-reason" className="min-w-[10rem] flex-1">
                    <Input
                      id="slot-reason"
                      value={reason}
                      placeholder="例如：校运会"
                      onChange={(event) => setReason(event.target.value)}
                    />
                  </Field>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    leftIcon={<CalendarOff className="size-3.5" />}
                    onClick={() => changeMutation.mutate({ kind: 'cancel', reason })}
                  >
                    本周停课
                  </Button>
                </div>

                <div className="flex flex-wrap items-end gap-2 border-t border-border pt-2.5">
                  <Field label="调到哪天" htmlFor="slot-swap-date" className="min-w-[9rem]">
                    <Input
                      id="slot-swap-date"
                      type="date"
                      value={swapDate}
                      onChange={(event) => setSwapDate(event.target.value)}
                    />
                  </Field>
                  <Field label="开始" htmlFor="slot-swap-start" className="w-[6.5rem]">
                    <Select
                      id="slot-swap-start"
                      value={swapStart}
                      options={periodOptions(maxPeriod)}
                      onChange={(event) => setSwapStart(event.target.value)}
                    />
                  </Field>
                  <Field label="结束" htmlFor="slot-swap-end" className="w-[6.5rem]">
                    <Select
                      id="slot-swap-end"
                      value={swapEnd}
                      options={periodOptions(maxPeriod)}
                      onChange={(event) => setSwapEnd(event.target.value)}
                    />
                  </Field>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    leftIcon={<MoveRight className="size-3.5" />}
                    onClick={() =>
                      changeMutation.mutate({
                        kind: 'swap',
                        toDate: swapDate,
                        toStart: Number(swapStart),
                        toEnd: Number(swapEnd),
                      })
                    }
                  >
                    调课
                  </Button>
                </div>

                <p className="text-[11px] text-fg-subtle">
                  停课只影响 {sourceDate ? formatMonthDay(sourceDate) : '本周原课日'} 这一天；调课会把
                  {sourceDate ? ` ${formatMonthDay(sourceDate)} ` : '原课'} 的课移到上面选择的日期与节次。
                  课程本身仍然保留在课表里。
                  {parseDateOnly(swapDate) ? '' : ' 调课前请先选择目标日期。'}
                </p>
              </>
            )}
          </section>
        ) : (
          <p className="flex items-center gap-1.5 text-[11px] text-fg-subtle">
            <Plus className="size-3.5 shrink-0" aria-hidden />
            添加后可以在课程块上点开，做本周的停课或调课。
          </p>
        )}
      </div>
    </Dialog>
  );
}

function weekNumberOrNull(value: string): number | null {
  const text = value.trim();
  if (!/^\d{1,2}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 30 ? n : null;
}

/**
 * 停课/调课的源日期。
 *  - 模板课：按模板课星期在当前视图周定位（跨周查看时也能翻到那一周）；
 *  - 调课移入块：源日期就是 movedFrom.date（可能不在当前视图周内，按星期查本周会查错）。
 */
function sourceDateOf(
  block: DayBlock | null,
  weekDays: { weekday: number; date: string }[],
): string {
  if (!block?.slot) return '';
  if (block.mode === 'swapped-in' && block.slot.movedFrom) return block.slot.movedFrom.date;
  return weekDays.find((item) => item.weekday === block.slot?.weekday)?.date ?? '';
}

function periodOptions(maxPeriod: number): { value: string; label: string }[] {
  return Array.from({ length: Math.max(1, maxPeriod) }, (_, index) => ({
    value: String(index + 1),
    label: `第 ${index + 1} 节`,
  }));
}
