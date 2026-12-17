import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BellRing, Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { fieldErrors } from '@/lib/schemas';
import { noticeApi } from './api';
import { noticeKeys } from './keys';
import {
  NOTICE_CATEGORY_OPTIONS,
  fromDateTimeLocalValue,
  toDateTimeLocalValue,
} from './meta';
import { publishNoticeSchema } from './schemas';
import type { NoticeCategory, NoticeRow } from './types';

interface FormState {
  title: string;
  content: string;
  category: NoticeCategory;
  pinned: boolean;
  expiresAt: string;
}

const EMPTY: FormState = {
  title: '',
  content: '',
  category: 'general',
  pinned: false,
  expiresAt: '',
};

const CATEGORY_VALUES: NoticeCategory[] = ['general', 'urgent', 'activity', 'score', 'file'];

function toCategory(value: string | null | undefined): NoticeCategory {
  return CATEGORY_VALUES.includes(value as NoticeCategory)
    ? (value as NoticeCategory)
    : 'general';
}

/** 已有通知 → 表单初值（列表行没有正文，所以编辑一律从详情抽屉进来） */
function toForm(notice: NoticeRow): FormState {
  return {
    title: notice.title,
    content: notice.content ?? notice.excerpt ?? '',
    category: toCategory(notice.category),
    pinned: notice.pinned,
    expiresAt: notice.expiresAt ? toDateTimeLocalValue(notice.expiresAt) : '',
  };
}

export interface PublishNoticeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  /** 传了就是编辑（PATCH /notices/:id），不传是新建（POST /notices） */
  notice?: NoticeRow | null;
  onPublished?: () => void;
}

/**
 * 发布 / 编辑通知：标题 / 正文 / 分类 / 置顶 / 过期时间（班委及以上）。
 *
 * 双模式的理由和 `signup/GroupFormDialog` 一致：新建与编辑的字段完全一样
 * （后端 `createNoticeSchema` 与 `updateNoticeSchema` 字段集相同，只是 PATCH 全可选），
 * 两套表单只会多一份维护成本。编辑时**不传 attachments**，附件保持原样。
 */
export function PublishNoticeDialog({
  open,
  onOpenChange,
  classCode,
  notice,
  onPublished,
}: PublishNoticeDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const editing = Boolean(notice);

  /** 打开时重填：编辑用现有值，新建用空表单。用 `id#updatedAt` 做签名，避免父级刷新冲掉输入 */
  const signature = notice ? `${notice.id}#${notice.updatedAt}#${notice.content ? 1 : 0}` : 'new';
  useEffect(() => {
    if (!open) return;
    setForm(notice ? toForm(notice) : EMPTY);
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, signature]);

  const patch = (next: Partial<FormState>) => setForm((prev) => ({ ...prev, ...next }));

  const mutation = useMutation({
    mutationFn: async () => {
      const parsed = publishNoticeSchema.safeParse(form);
      if (!parsed.success) {
        setErrors(fieldErrors(parsed.error));
        throw new Error('invalid');
      }
      setErrors({});
      const payload = {
        title: parsed.data.title,
        content: parsed.data.content,
        category: parsed.data.category,
        pinned: parsed.data.pinned,
        expiresAt: fromDateTimeLocalValue(parsed.data.expiresAt),
      };
      if (notice) return noticeApi.update(notice.id, payload);
      return noticeApi.create(payload, classCode ?? undefined);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: noticeKeys.listPrefix });
      void queryClient.invalidateQueries({ queryKey: noticeKeys.unread(classCode) });
      if (notice) {
        void queryClient.invalidateQueries({ queryKey: noticeKeys.detail(notice.id) });
      }
      toast.success(
        editing ? '通知已更新' : '通知已发布',
        form.pinned ? '已置顶，会排在列表最前面' : undefined,
      );
      setForm(EMPTY);
      setErrors({});
      onOpenChange(false);
      onPublished?.();
    },
    onError: (error) => {
      if (error instanceof Error && error.message === 'invalid') return; // 校验已在表单上提示
      toast.error(errorMessage(error));
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && mutation.isPending) return;
        onOpenChange(next);
      }}
      title={editing ? '编辑通知' : '发布通知'}
      description={
        editing
          ? '保存后列表与详情立即生效；已读回执、附件保持不变'
          : '发布后全班可见；紧急分类会在列表里红色标记'
      }
      size="md"
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button
            variant="outline"
            onClick={() => {
              setForm(EMPTY);
              setErrors({});
              onOpenChange(false);
            }}
            disabled={mutation.isPending}
          >
            取消
          </Button>
          <Button
            loading={mutation.isPending}
            leftIcon={
              editing ? <Save className="size-4" /> : <BellRing className="size-4" />
            }
            onClick={() => mutation.mutate()}
          >
            {editing ? '保存修改' : '发布'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="标题" required error={errors.title} htmlFor="notice-title">
          <Input
            id="notice-title"
            value={form.title}
            maxLength={200}
            invalid={Boolean(errors.title)}
            placeholder="例如：周三下午班会调整到 4 点"
            onChange={(event) => patch({ title: event.target.value })}
          />
        </Field>

        <Field
          label="正文"
          required
          error={errors.content}
          htmlFor="notice-content"
          hint={`${form.content.length} / 20000`}
        >
          <Textarea
            id="notice-content"
            rows={7}
            value={form.content}
            invalid={Boolean(errors.content)}
            placeholder="写清楚时间、地点、要带的东西…"
            onChange={(event) => patch({ content: event.target.value })}
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="分类" htmlFor="notice-category">
            <Select
              id="notice-category"
              value={form.category}
              options={NOTICE_CATEGORY_OPTIONS.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(event) => patch({ category: event.target.value as NoticeCategory })}
            />
          </Field>

          <Field
            label="过期时间"
            htmlFor="notice-expires"
            hint={form.expiresAt ? undefined : '留空表示长期有效'}
          >
            <div className="flex items-center gap-1.5">
              <Input
                id="notice-expires"
                type="datetime-local"
                value={form.expiresAt}
                onChange={(event) => patch({ expiresAt: event.target.value })}
              />
              {form.expiresAt ? (
                <Button variant="ghost" size="sm" onClick={() => patch({ expiresAt: '' })}>
                  清除
                </Button>
              ) : null}
            </div>
          </Field>
        </div>

        <button
          type="button"
          onClick={() => patch({ pinned: !form.pinned })}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-[10px] border px-3 py-2.5 text-left transition-colors min-h-11',
            form.pinned
              ? 'border-warning/45 bg-warning-soft'
              : 'border-border bg-surface hover:bg-surface-hover',
          )}
          aria-pressed={form.pinned}
        >
          <span
            className={cn(
              'flex size-4 shrink-0 items-center justify-center rounded-[4px] border',
              form.pinned ? 'border-warning bg-warning text-white' : 'border-border-strong bg-surface',
            )}
            aria-hidden
          >
            {form.pinned ? <span className="text-[10px] leading-none">✓</span> : null}
          </span>
          <span className="min-w-0">
            <span className="block text-[13px] font-medium text-fg">置顶</span>
            <span className="block text-[11px] text-fg-subtle">置顶通知排在列表最前，适合班务安排</span>
          </span>
        </button>

        <p className="text-[11px] text-fg-subtle">
          过期后通知会自动从列表里消失；留空表示长期有效。
          {form.expiresAt ? ` · 当前截止：${form.expiresAt.replace('T', ' ')}` : ''}
        </p>
      </div>
    </Dialog>
  );
}
