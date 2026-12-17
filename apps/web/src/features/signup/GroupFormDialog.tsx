import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { signupApi, type CreateGroupBody, type UpdateGroupBody } from './api';
import { signupKeys } from './keys';
import { MODE_META, type SignupMode } from './meta';
import type { GroupRow } from './types';

export interface GroupFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activityId: string;
  /** 传了就是编辑，不传是新建 */
  group?: GroupRow | null;
  /** 新建/编辑成功后回调（父级用来滚动到新卡片或提示） */
  onSaved?: (group: GroupRow) => void;
}

interface FormState {
  name: string;
  description: string;
  capacity: string;
  mode: SignupMode;
  perUserLimit: string;
  allowWaitlist: boolean;
  mutexKey: string;
  sortOrder: string;
}

const MODE_OPTIONS = (Object.keys(MODE_META) as SignupMode[]).map((mode) => ({
  value: mode,
  label: `${MODE_META[mode].label} · ${mode}`,
}));

const emptyForm = (): FormState => ({
  name: '',
  description: '',
  capacity: '30',
  mode: 'M1',
  perUserLimit: '1',
  allowWaitlist: true,
  mutexKey: '',
  sortOrder: '0',
});

/** 已有组别 → 表单初值；数字转字符串是为了让输入框能中途为空 */
function toForm(group: GroupRow): FormState {
  return {
    name: group.name,
    description: group.description ?? '',
    capacity: String(group.capacity),
    mode: group.mode,
    perUserLimit: String(group.perUserLimit),
    allowWaitlist: group.allowWaitlist,
    mutexKey: group.mutexKey ?? '',
    sortOrder: String(group.sortOrder),
  };
}

/**
 * 班委建组 / 改组（契约 §4：`POST /activities/:id/groups`、`PATCH /groups/:gid`）。
 *
 * 为什么单独一个对话框而不是行内编辑：
 *   - 组别字段有 8 个，其中 `mode` 会影响名额算法（M1 满即拒、M2 满转候补…），
 *     行内改容易误触；
 *   - 建组与改组字段完全一致，双模式比两套表单少一半维护量。
 *
 * 编辑态的两个限制直接写在界面上，不让人试错：
 *   - 容量不能低于当前已确认人数（后端会拒；先让人看清再输）
 *   - 模式改动只影响之后的报名，已产生的记录不会被重算（后端口径）
 */
export function GroupFormDialog({ open, onOpenChange, activityId, group, onSaved }: GroupFormDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const editing = Boolean(group);

  const [form, setForm] = useState<FormState>(emptyForm);
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});

  /** 打开时重填：编辑用现有值，新建用空表单。用 `id` 做签名，避免父级刷新冲掉输入 */
  const signature = group ? `${group.id}#${group.capacity}#${group.name}` : 'new';
  useEffect(() => {
    if (!open) return;
    setForm(group ? toForm(group) : emptyForm());
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, signature]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  const confirmed = group?.confirmed ?? 0;

  const mutation = useMutation({
    mutationFn: async (): Promise<GroupRow> => {
      const payload: CreateGroupBody = {
        name: form.name.trim(),
        capacity: Number(form.capacity),
        mode: form.mode,
        perUserLimit: Number(form.perUserLimit),
        allowWaitlist: form.allowWaitlist,
        sortOrder: Number(form.sortOrder) || 0,
      };
      if (form.description.trim()) payload.description = form.description.trim();
      else if (group) payload.description = '';
      if (form.mutexKey.trim()) payload.mutexKey = form.mutexKey.trim();
      else if (group) payload.mutexKey = '';

      if (group) {
        return signupApi.updateGroup(group.id, payload as UpdateGroupBody);
      }
      return signupApi.createGroup(activityId, payload);
    },
    onSuccess: (saved) => {
      toast.success(editing ? '组别已更新' : '组别已创建', editing ? saved.name : `${saved.name} · 学生现在可以报名了`);
      void queryClient.invalidateQueries({ queryKey: signupKeys.groups(activityId) });
      void queryClient.invalidateQueries({ queryKey: signupKeys.roster(activityId) });
      // 活动详情里的组别计数也会变，一并刷新
      void queryClient.invalidateQueries({ queryKey: signupKeys.activityPrefix });
      onSaved?.(saved);
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error(editing ? '更新失败' : '创建失败', errorMessage(error));
    },
  });

  /** 提交前本地校验：把能提前发现的问题挡在请求之前 */
  const validate = (): boolean => {
    const next: Partial<Record<keyof FormState, string>> = {};

    const name = form.name.trim();
    if (!name) next.name = '请填组别名称';
    else if (name.length > 64) next.name = '最多 64 个字';

    const capacityRaw = form.capacity.trim();
    const capacity = Number(capacityRaw);
    if (capacityRaw === '' || !Number.isInteger(capacity) || capacity < 0) {
      next.capacity = '请填 0 或正整数';
    } else if (capacity > 10000) next.capacity = '最多 10000';
    else if (editing && capacity < confirmed) {
      next.capacity = `已有 ${confirmed} 人确认，不能少于这个数（先把人移出再改）`;
    }

    const perUserLimit = Number(form.perUserLimit);
    if (!Number.isInteger(perUserLimit) || perUserLimit < 1 || perUserLimit > 10) {
      next.perUserLimit = '每人限报 1–10 次';
    }

    if (form.mutexKey.trim().length > 32) next.mutexKey = '最多 32 个字符';

    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = () => {
    if (!validate()) return;
    mutation.mutate();
  };

  const modeDesc = MODE_META[form.mode].desc;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? '编辑组别' : '新建组别'}
      description={
        editing
          ? '改动只影响之后的报名，已产生的报名记录不会被重算'
          : '组别是报名的前提，建好后学生才能在「报名」页看到并报名'
      }
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            取消
          </Button>
          <Button onClick={submit} loading={mutation.isPending}>
            {editing ? '保存修改' : '创建组别'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="组别名称" required error={errors.name} hint="例如「上午场」「正方」「志愿者」">
          <Input
            value={form.name}
            onChange={(e) => set('name', e.currentTarget.value)}
            placeholder="学生看到的就是这个名字"
            maxLength={64}
            invalid={Boolean(errors.name)}
          />
        </Field>

        <Field label="说明" error={errors.description} hint="可选，显示在组别卡片上">
          <Input
            value={form.description}
            onChange={(e) => set('description', e.currentTarget.value)}
            placeholder="例如：限报 30 人，先到先得"
            maxLength={255}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="名额"
            required
            error={errors.capacity}
            hint={
              editing && confirmed > 0
                ? `已有 ${confirmed} 人确认，不能低于此数`
                : '0 表示名额为 0（M1/M2 会直接满员，不是不限名额）'
            }
          >
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={10000}
              value={form.capacity}
              onChange={(e) => set('capacity', e.currentTarget.value)}
              invalid={Boolean(errors.capacity)}
            />
          </Field>

          <Field label="每人限报" error={errors.perUserLimit} hint="同一人最多报几次">
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={10}
              value={form.perUserLimit}
              onChange={(e) => set('perUserLimit', e.currentTarget.value)}
              invalid={Boolean(errors.perUserLimit)}
            />
          </Field>
        </div>

        <Field label="名额模式" hint={modeDesc}>
          <Select
            value={form.mode}
            onChange={(e) => set('mode', e.currentTarget.value as SignupMode)}
            options={MODE_OPTIONS}
          />
        </Field>

        {/*
          候补开关只在「满即拒/满转候补」下有实际意义：
          M1 是明确拒绝候补的模式，勾了也不生效，所以按模式禁用并说明，
          比让人勾了没反应好。
        */}
        <label className="flex items-start justify-between gap-3 rounded-[10px] border border-border px-3 py-3">
          <span className="min-w-0">
            <span className="block text-[13px] font-medium text-fg">允许候补</span>
            <span className="mt-0.5 block text-[12px] leading-relaxed text-fg-muted">
              {form.mode === 'M1'
                ? '「满即拒」模式下不排队，候补开关不生效'
                : '名额满了自动进入候补队列，有人取消就转正'}
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={form.allowWaitlist}
            disabled={form.mode === 'M1'}
            onChange={(e) => set('allowWaitlist', e.currentTarget.checked)}
            className="mt-1 size-5 shrink-0 accent-[hsl(var(--brand))] disabled:opacity-40"
          />
        </label>

        <Field
          label="互斥标记"
          error={errors.mutexKey}
          hint="可选：同一人不能同时报有相同标记的组（例如都填「上午场」）"
        >
          <Input
            value={form.mutexKey}
            onChange={(e) => set('mutexKey', e.currentTarget.value)}
            placeholder="留空表示不互斥"
            maxLength={32}
          />
        </Field>

        <Field label="排序" hint="数字小的排前面">
          <Input
            type="number"
            inputMode="numeric"
            value={form.sortOrder}
            onChange={(e) => set('sortOrder', e.currentTarget.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}
