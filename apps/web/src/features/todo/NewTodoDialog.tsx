import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListPlus, Save, User, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { fieldErrors } from '@/lib/schemas';
import { todoApi } from './api';
import { todoKeys } from './keys';
import { PRIORITY_OPTIONS, fromDateTimeLocalValue, toDateTimeLocalValue } from './meta';
import { newTodoSchema } from './schemas';
import type { TodoKind, TodoPriority, TodoRow } from './types';

interface FormState {
  title: string;
  description: string;
  kind: TodoKind;
  assigneeSno: string;
  dueAt: string;
  priority: string;
}

/** 默认截止：明天 22:00（最常用的「今晚/明晚做完」） */
function defaultDue(): string {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(22, 0, 0, 0);
  return toDateTimeLocalValue(date);
}

function emptyForm(kind: TodoKind): FormState {
  return {
    title: '',
    description: '',
    kind,
    assigneeSno: '',
    dueAt: defaultDue(),
    priority: '2',
  };
}

/**
 * 已有待办 → 表单初值。
 * `kind` / 指派对象只是只读展示：后端 `updateTodoSchema` 只放行
 * title / description / dueAt / priority，这两个字段传了也会被 strip。
 */
function toForm(todo: TodoRow): FormState {
  return {
    title: todo.title,
    description: todo.description ?? '',
    kind: todo.kind === 'class' ? 'class' : 'personal',
    assigneeSno: todo.assigneeSno ?? '',
    dueAt: todo.dueAt ? toDateTimeLocalValue(todo.dueAt) : '',
    priority: String(todo.priority === 1 || todo.priority === 3 ? todo.priority : 2),
  };
}

export interface NewTodoDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  /** 班委才能建班级待办 / 指派给别人 */
  canAssign: boolean;
  /** 默认 scope（在「班级」tab 上点新建时预选班级待办） */
  defaultKind?: TodoKind;
  /** 传了就是编辑（`PATCH /todos/:id`），不传是新建 */
  todo?: TodoRow | null;
  onCreated?: () => void;
}

/**
 * 新建 / 编辑待办：个人（只给自己）/ 班级（全班或指派给某人）。
 *
 * 双模式的写法和 `signup/GroupFormDialog` 一致：新建与编辑字段完全重叠，
 * 编辑态只是把「类型 / 指派对象」降级成只读说明 —— 后端 PATCH 改不了它们，
 * 摆成可点的下拉只会让人改完发现没生效。
 */
export function NewTodoDialog({
  open,
  onOpenChange,
  classCode,
  canAssign,
  defaultKind = 'personal',
  todo,
  onCreated,
}: NewTodoDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const editing = Boolean(todo);
  const [form, setForm] = useState<FormState>(() => emptyForm(defaultKind));
  const [errors, setErrors] = useState<Record<string, string>>({});

  /** 打开时重填：编辑用现有值，新建用默认值。签名里带 id/字段，避免父级刷新冲掉输入 */
  const signature = todo
    ? `${todo.id}#${todo.title}#${todo.dueAt ?? ''}#${todo.priority}#${todo.description ?? ''}`
    : `new#${defaultKind}`;
  useEffect(() => {
    if (!open) return;
    setForm(todo ? toForm(todo) : emptyForm(defaultKind));
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, signature]);

  const assignees = useQuery({
    queryKey: todoKeys.assignees(classCode),
    queryFn: () => todoApi.assignees(classCode ?? undefined),
    enabled: open && !editing && canAssign && Boolean(classCode),
    staleTime: 60_000,
  });

  const assigneeOptions = useMemo(() => {
    const people = assignees.data ?? [];
    const list = people.map((person) => ({
      value: person.sno,
      label:
        person.sno === user?.sno ? `${person.name}（我）` : `${person.name} · ${person.sno}`,
    }));
    return [{ value: '', label: '全班（任何人完成即算）' }, ...list];
  }, [assignees.data, user?.sno]);

  const patch = (next: Partial<FormState>) => setForm((prev) => ({ ...prev, ...next }));

  const reset = () => {
    setForm(emptyForm(defaultKind));
    setErrors({});
  };

  const mutation = useMutation({
    mutationFn: async () => {
      const parsed = newTodoSchema.safeParse(form);
      if (!parsed.success) {
        setErrors(fieldErrors(parsed.error));
        throw new Error('invalid');
      }
      setErrors({});
      const isClass = parsed.data.kind === 'class';
      if (todo) {
        // 编辑：只提交后端放行的四个字段（描述空串 = 清空，截止空 = 无截止）
        return todoApi.update(todo.id, {
          title: parsed.data.title,
          description: parsed.data.description.trim() || null,
          dueAt: fromDateTimeLocalValue(parsed.data.dueAt),
          priority: Number(parsed.data.priority) as TodoPriority,
        });
      }
      return todoApi.create(
        {
          title: parsed.data.title,
          description: parsed.data.description.trim() || undefined,
          kind: parsed.data.kind,
          // 个人待办恒指派给自己；班级待办空串 = 全班
          assigneeSno: isClass
            ? parsed.data.assigneeSno || null
            : (user?.sno ?? null),
          dueAt: fromDateTimeLocalValue(parsed.data.dueAt),
          priority: Number(parsed.data.priority) as TodoPriority,
        },
        classCode ?? undefined,
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: todoKeys.listPrefix });
      void queryClient.invalidateQueries({ queryKey: todoKeys.summary(classCode) });
      toast.success(
        editing ? '待办已更新' : '待办已创建',
        editing ? undefined : form.kind === 'class' ? '全班都能看到这条待办' : undefined,
      );
      if (!editing) reset();
      onOpenChange(false);
      onCreated?.();
    },
    onError: (error) => {
      if (error instanceof Error && error.message === 'invalid') return;
      toast.error(editing ? '保存失败' : '创建失败', errorMessage(error));
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && mutation.isPending) return;
        onOpenChange(next);
      }}
      title={editing ? '编辑待办' : '新建待办'}
      description={
        editing
          ? '可以改标题、描述、截止时间与优先级；类型和指派对象建好后不能改'
          : canAssign
            ? '可以建个人待办，也可以给班级派活'
            : '新建的待办会指派给你自己'
      }
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button
            variant="outline"
            disabled={mutation.isPending}
            onClick={() => {
              if (!editing) reset();
              onOpenChange(false);
            }}
          >
            取消
          </Button>
          <Button
            loading={mutation.isPending}
            leftIcon={editing ? <Save className="size-4" /> : <ListPlus className="size-4" />}
            onClick={() => mutation.mutate()}
          >
            {editing ? '保存修改' : '创建'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {editing ? (
          <p className="flex items-start gap-1.5 rounded-[10px] border border-border bg-surface-2 px-3 py-2 text-[12px] leading-relaxed text-fg-muted">
            {todo?.kind === 'class' ? (
              <Users className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            ) : (
              <User className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            )}
            <span>
              这是一条{todo?.kind === 'class' ? '班级' : '个人'}待办
              {todo?.kind === 'class'
                ? `，当前指派给 ${todo.assigneeName || todo.assigneeSno || '全班'}`
                : ''}
              。类型与指派对象不可修改，要换人就删掉重派。
            </span>
          </p>
        ) : canAssign ? (
          <div className="grid grid-cols-2 gap-1 rounded-[10px] bg-surface-2 p-1">
            {(
              [
                { value: 'personal', label: '个人待办' },
                { value: 'class', label: '班级待办' },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() =>
                  patch({ kind: option.value, assigneeSno: option.value === 'personal' ? '' : form.assigneeSno })
                }
                className={cn(
                  'h-9 rounded-[8px] text-[13px] font-medium transition-colors',
                  form.kind === option.value
                    ? 'bg-surface text-fg shadow-card'
                    : 'text-fg-muted hover:text-fg',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : null}

        <Field label="标题" required error={errors.title} htmlFor="todo-title">
          <Input
            id="todo-title"
            value={form.title}
            maxLength={200}
            invalid={Boolean(errors.title)}
            placeholder="例如：交高数作业"
            onChange={(event) => patch({ title: event.target.value })}
          />
        </Field>

        <Field label="描述" error={errors.description} htmlFor="todo-desc" hint="可选">
          <Textarea
            id="todo-desc"
            rows={3}
            value={form.description}
            invalid={Boolean(errors.description)}
            placeholder="补充说明、交付要求…"
            onChange={(event) => patch({ description: event.target.value })}
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="截止时间" htmlFor="todo-due" hint={form.dueAt ? undefined : '留空表示没有截止'}>
            <Input
              id="todo-due"
              type="datetime-local"
              value={form.dueAt}
              onChange={(event) => patch({ dueAt: event.target.value })}
            />
          </Field>

          <Field label="优先级" htmlFor="todo-priority">
            <Select
              id="todo-priority"
              value={form.priority}
              options={PRIORITY_OPTIONS}
              onChange={(event) => patch({ priority: event.target.value })}
            />
          </Field>
        </div>

        {editing ? null : form.kind === 'class' ? (
          <Field
            label="指派对象"
            htmlFor="todo-assignee"
            hint={assignees.isError ? errorMessage(assignees.error) : '留「全班」表示人人有责'}
          >
            <Select
              id="todo-assignee"
              value={form.assigneeSno}
              options={assigneeOptions}
              onChange={(event) => patch({ assigneeSno: event.target.value })}
            />
          </Field>
        ) : (
          <p className="flex items-center gap-1.5 rounded-[10px] border border-border bg-surface-2 px-3 py-2 text-[12px] text-fg-muted">
            <Users className="size-3.5 shrink-0" aria-hidden />
            个人待办只有你自己能看到，也会指派给你自己。
          </p>
        )}
      </div>
    </Dialog>
  );
}
