import { useEffect, useMemo, useState } from 'react';
import { PenLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { MANUAL_CATEGORIES, categoryLabel } from './types';

export interface PersonOption {
  sno: string;
  name: string;
  className?: string;
}

export interface ManualEntryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  persons: PersonOption[];
  personsLoading?: boolean;
  /** 成功之后由页面 invalidate 积分相关 query */
  onSuccess: () => void;
}

interface FormValues {
  sno: string;
  delta: string;
  category: string;
  reason: string;
}

const EMPTY: FormValues = { sno: '', delta: '1', category: 'course', reason: '' };

/**
 * 手工录分：`POST /score/entries?classCode=`
 * body = {sno, delta, category, reason}（delta 后端限制 -100…100 的整数）。
 */
export function ManualEntryDialog({
  open,
  onOpenChange,
  classCode,
  persons,
  personsLoading = false,
  onSuccess,
}: ManualEntryDialogProps) {
  const toast = useToast();
  const [values, setValues] = useState<FormValues>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  // 每次打开都从干净状态开始
  useEffect(() => {
    if (open) {
      setValues(EMPTY);
      setErrors({});
    }
  }, [open]);

  const personOptions = useMemo(
    () =>
      persons.map((p) => ({
        value: p.sno,
        label: `${p.name}（${p.sno}）`,
      })),
    [persons],
  );

  const setField = (key: keyof FormValues, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: '', _: '' }));
  };

  const submit = async () => {
    const delta = Number(values.delta);
    const next: Record<string, string> = {};
    if (!values.sno) next.sno = '请选择同学';
    if (!Number.isInteger(delta) || delta === 0) next.delta = '分值必须是非 0 整数';
    else if (delta < -100 || delta > 100) next.delta = '分值范围 -100 ~ 100';
    if (!values.reason.trim()) next.reason = '请填写事由（结算后会出现在明细里）';
    else if (values.reason.trim().length > 255) next.reason = '事由最多 255 字';
    if (Object.keys(next).length > 0) {
      setErrors(next);
      return;
    }

    setSubmitting(true);
    try {
      await api.post(
        '/score/entries',
        {
          sno: values.sno,
          delta,
          category: values.category,
          reason: values.reason.trim(),
        },
        { query: { classCode: classCode ?? undefined } },
      );
      toast.success('已录入一条积分分录');
      onOpenChange(false);
      onSuccess();
    } catch (err) {
      setErrors({ _: errorMessage(err, '录分失败') });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="手工录分"
      description="写入一条立即生效的分录（可正可负）；录错了可以作废，原始记录不会删除。"
      dismissible={!submitting}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button onClick={submit} loading={submitting} leftIcon={<PenLine className="size-4" />}>
            录入
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="同学" htmlFor="cp-score-sno" error={errors.sno} required>
          <Select
            id="cp-score-sno"
            value={values.sno}
            placeholder={personsLoading ? '正在加载花名册…' : '请选择同学'}
            options={personOptions}
            disabled={personsLoading || submitting}
            invalid={Boolean(errors.sno)}
            onChange={(event) => setField('sno', event.target.value)}
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="分值"
            htmlFor="cp-score-delta"
            error={errors.delta}
            hint="正数加分，负数扣分"
            required
          >
            <Input
              id="cp-score-delta"
              type="number"
              inputMode="numeric"
              min={-100}
              max={100}
              step={1}
              value={values.delta}
              invalid={Boolean(errors.delta)}
              onChange={(event) => setField('delta', event.target.value)}
            />
          </Field>
          <Field label="类别" htmlFor="cp-score-category">
            <Select
              id="cp-score-category"
              value={values.category}
              options={MANUAL_CATEGORIES.map((c) => ({ value: c, label: categoryLabel(c) }))}
              onChange={(event) => setField('category', event.target.value)}
            />
          </Field>
        </div>

        <Field label="事由" htmlFor="cp-score-reason" error={errors.reason} required>
          <Input
            id="cp-score-reason"
            value={values.reason}
            maxLength={255}
            placeholder="例如：运动会志愿者 +5"
            invalid={Boolean(errors.reason)}
            onChange={(event) => setField('reason', event.target.value)}
          />
        </Field>

        {errors._ ? (
          <p className="rounded-[8px] bg-danger-soft px-3 py-2 text-[12px] text-danger">{errors._}</p>
        ) : null}
      </div>
    </Dialog>
  );
}
