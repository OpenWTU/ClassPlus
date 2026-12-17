import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import {
  DUTY_PRESETS,
  ROLE_OPTIONS,
  STATUS_OPTIONS,
  dutyLabel,
  roleLabel,
  type PersonItem,
} from './types';

export interface MemberEditDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  person: PersonItem | null;
  classCode: string | null;
  onSuccess: () => void;
}

interface FormValues {
  role: string;
  duty: string;
  status: string;
  name: string;
  phone: string;
}

/**
 * 编辑成员：`PATCH /identity/persons/:sno`
 * body = {role?, duty?, status?, name?, phone?, classCode?}
 *
 * 注意：role/duty 的落点是 `classCode`（多班时后端用它决定改哪个班的关系），
 * 所以这里始终显式带上当前班级；只改 role/duty 时不传其它字段。
 */
export function MemberEditDialog({
  open,
  onOpenChange,
  person,
  classCode,
  onSuccess,
}: MemberEditDialogProps) {
  const toast = useToast();
  const [values, setValues] = useState<FormValues>({ role: 'student', duty: '', status: 'active', name: '', phone: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open || !person) return;
    setValues({
      role: person.role ?? 'student',
      duty: person.duty ?? '',
      status: person.status ?? 'active',
      name: person.name,
      phone: person.phone ?? '',
    });
    setErrors({});
  }, [open, person]);

  const setField = (key: keyof FormValues, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: '', _: '' }));
  };

  const submit = async () => {
    if (!person) return;
    const next: Record<string, string> = {};
    if (!values.name.trim()) next.name = '姓名不能为空';
    if (values.phone.length > 20) next.phone = '手机号最多 20 位';
    if (values.duty.length > 32) next.duty = '职务最多 32 个字符';
    if (Object.keys(next).length > 0) {
      setErrors(next);
      return;
    }

    const payload: Record<string, unknown> = {
      role: values.role,
      status: values.status,
      duty: values.duty.trim(),
      classCode: classCode ?? undefined,
    };
    // 姓名/电话只有改动过才提交，避免无意义审计
    if (values.name.trim() !== person.name) payload.name = values.name.trim();
    if ((values.phone.trim() || null) !== (person.phone ?? null)) payload.phone = values.phone.trim();

    setSubmitting(true);
    try {
      await api.patch(`/identity/persons/${person.sno}`, payload);
      toast.success('成员信息已更新');
      onOpenChange(false);
      onSuccess();
    } catch (err) {
      setErrors({ _: errorMessage(err, '更新失败') });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={person ? `编辑 ${person.name}` : '编辑成员'}
      description={person ? `${person.sno} · ${person.className}` : undefined}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button onClick={submit} loading={submitting} leftIcon={<Save className="size-4" />}>
            保存
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="姓名" htmlFor="cp-member-name" error={errors.name} required>
            <Input
              id="cp-member-name"
              value={values.name}
              maxLength={64}
              invalid={Boolean(errors.name)}
              onChange={(event) => setField('name', event.target.value)}
            />
          </Field>
          <Field label="手机号" htmlFor="cp-member-phone" error={errors.phone} hint="可留空">
            <Input
              id="cp-member-phone"
              value={values.phone}
              maxLength={20}
              inputMode="tel"
              invalid={Boolean(errors.phone)}
              onChange={(event) => setField('phone', event.target.value)}
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="班内角色" htmlFor="cp-member-role" hint={`当前：${roleLabel(person?.role)}`}>
            <Select
              id="cp-member-role"
              value={values.role}
              options={ROLE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              onChange={(event) => {
                const role = event.target.value;
                setValues((prev) => ({
                  ...prev,
                  role,
                  // 选班长自动是「班长」；降为同学/访客则清空职务，避免留下对不上的值
                  duty:
                    role === 'class_admin'
                      ? 'class-monitor'
                      : role === 'class_officer'
                        ? prev.duty || 'study-commissary'
                        : '',
                }));
                setErrors((prev) => ({ ...prev, role: '', duty: '', _: '' }));
              }}
            />
          </Field>
          <Field label="状态" htmlFor="cp-member-status" hint="离班后不计入在读人数">
            <Select
              id="cp-member-status"
              value={values.status}
              options={STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              onChange={(event) => setField('status', event.target.value)}
            />
          </Field>
        </div>

        {/*
          职务用下拉而不是自由输入：duty 是个标识（monitor/league/…），
          手打容易写成「团支书」这种中文，列表里就又变成对不上的值。
          只有选「班委」才需要填具体职务 —— 同学和班长不必选。
        */}
        {values.role === 'class_officer' ? (
          <Field
            label="具体职务"
            htmlFor="cp-member-duty"
            error={errors.duty}
            hint={
              person?.duty && dutyLabel(person.duty) === person.duty
                ? `当前：${person.duty}（不在预设里，保存后会被覆盖）`
                : `当前：${dutyLabel(person?.duty)}`
            }
          >
            <Select
              id="cp-member-duty"
              value={values.duty}
              options={[
                { value: '', label: '未指定' },
                ...DUTY_PRESETS.map((o) => ({ value: o.value, label: o.label })),
              ]}
              onChange={(event) => setField('duty', event.target.value)}
            />
          </Field>
        ) : null}

        {errors._ ? (
          <p className="rounded-[8px] bg-danger-soft px-3 py-2 text-[12px] text-danger">{errors._}</p>
        ) : null}
      </div>
    </Dialog>
  );
}
