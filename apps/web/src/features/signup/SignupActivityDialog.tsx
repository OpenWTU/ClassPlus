import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Rocket, Save, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import type { ActivityRow } from '@/features/checkin/types';
import { signupApi, type CreateGroupBody } from './api';
import { invalidateSignupAll } from './keys';
import { MODE_META, type SignupMode } from './meta';

export interface SignupActivityDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  /** 传入则为编辑现有活动；不传则为一步新建活动 */
  activity?: ActivityRow | null;
  /** 保存/创建成功后回调（返回活动 ID，便于父级立即选中） */
  onSaved?: (activity: ActivityRow) => void;
}

interface DraftGroupRow {
  key: string;
  name: string;
  capacity: string;
  mode: SignupMode;
  mutexKey: string;
}

interface FormState {
  title: string;
  description: string;
  startLocal: string;
  endLocal: string;
  signupMaxGroups: string;
  groups: DraftGroupRow[];
}

const MODE_OPTIONS = (Object.keys(MODE_META) as SignupMode[]).map((m) => ({
  value: m,
  label: `${MODE_META[m].short}（${m}）`,
}));

const DURATION_PRESETS = [
  { label: '24 小时', hours: 24 },
  { label: '3 天', hours: 72 },
  { label: '7 天', hours: 168 },
  { label: '14 天', hours: 336 },
] as const;

let keySeq = 1;
const nextKey = () => `g_${keySeq++}`;

function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

function defaultCreateForm(): FormState {
  const start = new Date();
  start.setSeconds(0, 0);
  const end = new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
  return {
    title: '',
    description: '',
    startLocal: toLocalInput(start),
    endLocal: toLocalInput(end),
    signupMaxGroups: '1',
    groups: [
      { key: nextKey(), name: '默认报名组', capacity: '40', mode: 'M2', mutexKey: '' },
    ],
  };
}

function toEditForm(activity: ActivityRow): FormState {
  return {
    title: activity.title,
    description: activity.description ?? '',
    startLocal: toLocalInput(new Date(activity.startAt)),
    endLocal: toLocalInput(new Date(activity.endAt)),
    signupMaxGroups: String(activity.signupMaxGroups ?? 2),
    groups: [],
  };
}

/**
 * 专用报名活动创建/编辑弹窗：
 * - 新建模式：标题、说明、时间（带快捷时长）、每人限报组数 + 内联初始组别构建器，
 *   支持「存为草稿」或「创建并立即发布」一步到位。
 * - 编辑模式：直接修改标题、说明、起止时间与每人限报组数。
 */
export function SignupActivityDialog({
  open,
  onOpenChange,
  classCode,
  activity,
  onSaved,
}: SignupActivityDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const editing = Boolean(activity);

  const [form, setForm] = useState<FormState>(defaultCreateForm);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitIntent, setSubmitIntent] = useState<'draft' | 'publish'>('publish');

  const sig = activity ? `${activity.id}#${activity.updatedAt}` : 'new';
  useEffect(() => {
    if (!open) return;
    setForm(activity ? toEditForm(activity) : defaultCreateForm());
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sig]);

  const setField = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: '' } : prev));
  };

  const applyDuration = (hours: number) => {
    const base = form.startLocal ? new Date(form.startLocal) : new Date();
    const validBase = Number.isNaN(base.getTime()) ? new Date() : base;
    const nextEnd = new Date(validBase.getTime() + hours * 3600_000);
    setField('endLocal', toLocalInput(nextEnd));
  };

  const applyGroupPreset = (preset: 'single' | 'mutex' | 'multi') => {
    if (preset === 'single') {
      setForm((prev) => ({
        ...prev,
        signupMaxGroups: '1',
        groups: [{ key: nextKey(), name: '默认报名组', capacity: '40', mode: 'M2', mutexKey: '' }],
      }));
    } else if (preset === 'mutex') {
      setForm((prev) => ({
        ...prev,
        signupMaxGroups: '1',
        groups: [
          { key: nextKey(), name: '方案 A / 上午场', capacity: '25', mode: 'M2', mutexKey: 'slot' },
          { key: nextKey(), name: '方案 B / 下午场', capacity: '25', mode: 'M2', mutexKey: 'slot' },
        ],
      }));
    } else {
      setForm((prev) => ({
        ...prev,
        signupMaxGroups: '2',
        groups: [
          { key: nextKey(), name: '策划宣传组', capacity: '10', mode: 'M2', mutexKey: '' },
          { key: nextKey(), name: '现场执行组', capacity: '15', mode: 'M2', mutexKey: '' },
          { key: nextKey(), name: '后勤保障组', capacity: '10', mode: 'M2', mutexKey: '' },
        ],
      }));
    }
    setErrors((prev) => ({ ...prev, groups: '' }));
  };

  const addGroupRow = () => {
    setForm((prev) => ({
      ...prev,
      groups: [
        ...prev.groups,
        {
          key: nextKey(),
          name: `组别 ${prev.groups.length + 1}`,
          capacity: '30',
          mode: 'M2',
          mutexKey: '',
        },
      ],
    }));
  };

  const updateGroupRow = (key: string, patch: Partial<DraftGroupRow>) => {
    setForm((prev) => ({
      ...prev,
      groups: prev.groups.map((g) => (g.key === key ? { ...g, ...patch } : g)),
    }));
    setErrors((prev) => (prev.groups ? { ...prev, groups: '' } : prev));
  };

  const removeGroupRow = (key: string) => {
    setForm((prev) => ({
      ...prev,
      groups: prev.groups.filter((g) => g.key !== key),
    }));
  };

  const validate = (publishNow: boolean): { groups?: CreateGroupBody[] } | null => {
    const next: Record<string, string> = {};

    const title = form.title.trim();
    if (!title) next.title = '请填写活动名称';
    else if (title.length > 128) next.title = '活动名称最多 128 字';

    const start = new Date(form.startLocal);
    const end = new Date(form.endLocal);
    if (Number.isNaN(start.getTime())) next.startLocal = '请选择开始时间';
    if (Number.isNaN(end.getTime())) next.endLocal = '请选择截止时间';
    if (!next.startLocal && !next.endLocal && end.getTime() <= start.getTime()) {
      next.endLocal = '截止时间必须晚于开始时间';
    }

    const maxG = Number(form.signupMaxGroups);
    if (!Number.isInteger(maxG) || maxG < 0 || maxG > 50) {
      next.signupMaxGroups = '请填 0–50 之间的整数（0 表示不限）';
    }

    let parsedGroups: CreateGroupBody[] | undefined;
    if (!editing) {
      if (publishNow && form.groups.length === 0) {
        next.groups = '立即发布前至少需要 1 个报名组别（否则学生看不到可报项）';
      } else {
        const names = new Set<string>();
        const built: CreateGroupBody[] = [];
        for (let i = 0; i < form.groups.length; i += 1) {
          const row = form.groups[i];
          const name = row.name.trim();
          const cap = Number(row.capacity);
          if (!name) {
            next.groups = `第 ${i + 1} 个组别缺少名称`;
            break;
          }
          if (names.has(name)) {
            next.groups = `组别名称「${name}」重复，请修改`;
            break;
          }
          names.add(name);
          if (!Number.isInteger(cap) || cap < 0 || cap > 10000) {
            next.groups = `组别「${name}」的名额必须是 0–10000 的整数`;
            break;
          }
          built.push({
            name,
            capacity: cap,
            mode: row.mode,
            allowWaitlist: row.mode !== 'M1',
            mutexKey: row.mutexKey.trim(),
            sortOrder: i + 1,
          });
        }
        parsedGroups = built;
      }
    }

    setErrors(next);
    if (Object.keys(next).length > 0) return null;
    return { groups: parsedGroups };
  };

  const mutation = useMutation({
    mutationFn: async (opts: { publishNow: boolean; groups?: CreateGroupBody[] }) => {
      const startIso = new Date(form.startLocal).toISOString();
      const endIso = new Date(form.endLocal).toISOString();
      const maxGroups = Number(form.signupMaxGroups);

      if (editing && activity) {
        return signupApi.updateActivity(activity.id, {
          title: form.title.trim(),
          description: form.description.trim(),
          startAt: startIso,
          endAt: endIso,
          signupMaxGroups: maxGroups,
        });
      }
      if (!classCode) throw new Error('请先选择班级工作区');
      return signupApi.createActivity({
        classCode,
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        startAt: startIso,
        endAt: endIso,
        signupMaxGroups: maxGroups,
        publishNow: opts.publishNow,
        groups: opts.groups,
      });
    },
    onSuccess: (saved, vars) => {
      invalidateSignupAll(queryClient, saved.id);
      if (editing) {
        toast.success('活动已更新', saved.title);
      } else if (vars.publishNow) {
        toast.success('报名活动已发布', `${saved.title} · 同学现在即可报名`);
      } else {
        toast.success('草稿已保存', `${saved.title} · 可继续调整组别后再发布`);
      }
      onSaved?.(saved);
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(editing ? '更新活动失败' : '创建活动失败', errorMessage(err));
    },
  });

  const handleSubmit = (publishNow: boolean) => {
    const validated = validate(publishNow);
    if (!validated) return;
    setSubmitIntent(publishNow ? 'publish' : 'draft');
    mutation.mutate({ publishNow, groups: validated.groups });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? '编辑报名活动' : '新建报名活动'}
      description={
        editing
          ? '修改活动基础信息与每人限报组数，不影响已有报名记录'
          : '填写基础信息并配置组别，可一步发布供全班同学直接报名'
      }
      size="lg"
      dismissible={!mutation.isPending}
      footer={
        editing ? (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
              取消
            </Button>
            <Button
              leftIcon={<Save className="size-4" />}
              loading={mutation.isPending}
              onClick={() => handleSubmit(false)}
            >
              保存修改
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
              取消
            </Button>
            <Button
              variant="outline"
              leftIcon={<Save className="size-4" />}
              loading={mutation.isPending && submitIntent === 'draft'}
              disabled={mutation.isPending}
              onClick={() => handleSubmit(false)}
            >
              存为草稿
            </Button>
            <Button
              leftIcon={<Rocket className="size-4" />}
              loading={mutation.isPending && submitIntent === 'publish'}
              disabled={mutation.isPending}
              onClick={() => handleSubmit(true)}
            >
              创建并立即发布
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        <Field label="活动名称" required error={errors.title}>
          <Input
            value={form.title}
            onChange={(e) => setField('title', e.currentTarget.value)}
            placeholder="例如：春季志愿服务分组、辩论赛报名、秋游方案选择"
            maxLength={128}
            invalid={Boolean(errors.title)}
          />
        </Field>

        <Field label="活动说明" hint="可选：填写集合地点、注意事项或分组要求">
          <Textarea
            value={form.description}
            onChange={(e) => setField('description', e.currentTarget.value)}
            placeholder="让学生一眼看清这个活动要做什么、报哪个组合适"
            rows={2}
            maxLength={2000}
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="开始时间" required error={errors.startLocal}>
            <Input
              type="datetime-local"
              value={form.startLocal}
              onChange={(e) => setField('startLocal', e.currentTarget.value)}
              invalid={Boolean(errors.startLocal)}
            />
          </Field>
          <Field label="报名截止时间" required error={errors.endLocal}>
            <Input
              type="datetime-local"
              value={form.endLocal}
              onChange={(e) => setField('endLocal', e.currentTarget.value)}
              invalid={Boolean(errors.endLocal)}
            />
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-fg-subtle">快捷截止：</span>
          {DURATION_PRESETS.map((p) => (
            <button
              key={p.hours}
              type="button"
              onClick={() => applyDuration(p.hours)}
              className="rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-fg-muted transition-colors hover:border-brand/50 hover:text-fg"
            >
              +{p.label}
            </button>
          ))}
        </div>

        <Field
          label="每人最多可报组数"
          error={errors.signupMaxGroups}
          hint="0 表示不限制；1 表示单选（每人只能报 1 个组别）；大于 1 可同时报多个不互斥组"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={50}
              value={form.signupMaxGroups}
              onChange={(e) => setField('signupMaxGroups', e.currentTarget.value)}
              className="w-28"
              invalid={Boolean(errors.signupMaxGroups)}
            />
            {[
              { v: '1', label: '单选（1组）' },
              { v: '2', label: '最多 2 组' },
              { v: '0', label: '不限' },
            ].map((opt) => (
              <button
                key={opt.v}
                type="button"
                onClick={() => setField('signupMaxGroups', opt.v)}
                className={
                  form.signupMaxGroups === opt.v
                    ? 'rounded-full border border-brand bg-brand/10 px-2.5 py-1 text-[12px] font-medium text-brand'
                    : 'rounded-full border border-border bg-surface px-2.5 py-1 text-[12px] text-fg-muted hover:text-fg'
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
        </Field>

        {!editing ? (
          <div className="space-y-2.5 rounded-card border border-border bg-surface-2 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[13px] font-medium text-fg">
                  初始报名组别（{form.groups.length}）
                </p>
                <p className="text-[11.5px] text-fg-muted">
                  创建活动时同步建好组别，发布后也可随时增删改
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => applyGroupPreset('single')}
                  className="rounded-md border border-border bg-surface px-2 py-1 text-[11px] text-fg-muted hover:text-fg"
                >
                  单组模板
                </button>
                <button
                  type="button"
                  onClick={() => applyGroupPreset('mutex')}
                  className="rounded-md border border-border bg-surface px-2 py-1 text-[11px] text-fg-muted hover:text-fg"
                >
                  双组互斥
                </button>
                <button
                  type="button"
                  onClick={() => applyGroupPreset('multi')}
                  className="rounded-md border border-border bg-surface px-2 py-1 text-[11px] text-fg-muted hover:text-fg"
                >
                  分工多组
                </button>
              </div>
            </div>

            {errors.groups ? (
              <p className="text-[12px] text-danger">{errors.groups}</p>
            ) : null}

            <div className="space-y-2">
              {form.groups.map((row, idx) => (
                <div
                  key={row.key}
                  className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-surface p-2.5 sm:grid-cols-12 sm:items-center"
                >
                  <div className="sm:col-span-4">
                    <Input
                      value={row.name}
                      onChange={(e) => updateGroupRow(row.key, { name: e.currentTarget.value })}
                      placeholder={`组别 ${idx + 1} 名称`}
                      maxLength={64}
                      className="h-9 text-[13px]"
                    />
                  </div>
                  <div className="flex items-center gap-1.5 sm:col-span-2">
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={10000}
                      value={row.capacity}
                      onChange={(e) => updateGroupRow(row.key, { capacity: e.currentTarget.value })}
                      placeholder="名额"
                      className="h-9 text-[13px]"
                      aria-label="名额"
                    />
                    <span className="shrink-0 text-[11px] text-fg-subtle">人</span>
                  </div>
                  <div className="sm:col-span-3">
                    <Select
                      value={row.mode}
                      onChange={(e) =>
                        updateGroupRow(row.key, { mode: e.currentTarget.value as SignupMode })
                      }
                      options={MODE_OPTIONS}
                    />
                  </div>
                  <div className="flex items-center gap-1.5 sm:col-span-3">
                    <Input
                      value={row.mutexKey}
                      onChange={(e) => updateGroupRow(row.key, { mutexKey: e.currentTarget.value })}
                      placeholder="互斥键(可选)"
                      maxLength={32}
                      className="h-9 text-[12px]"
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-9 w-9 shrink-0 px-0 text-fg-muted hover:text-danger"
                      aria-label={`移除组别 ${idx + 1}`}
                      onClick={() => removeGroupRow(row.key)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              leftIcon={<Plus className="size-3.5" />}
              onClick={addGroupRow}
            >
              添加一个组别
            </Button>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
