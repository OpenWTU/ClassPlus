import { useEffect, useState } from 'react';
import { UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { SNO_RE } from '@/lib/schemas';
import { DUTY_PRESETS, GENDER_OPTIONS, ROLE_OPTIONS, type PersonItem } from './types';

export interface CreateMemberDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  className?: string;
  onSuccess: () => void;
}

interface FormValues {
  sno: string;
  name: string;
  gender: string;
  phone: string;
  role: string;
  duty: string;
}

const EMPTY: FormValues = {
  sno: '',
  name: '',
  gender: 'unknown',
  phone: '',
  role: 'student',
  duty: '',
};

/**
 * 新增成员：`POST /identity/persons`
 * body = {sno, name, gender?, phone?, classCode, role?, duty?}
 *
 * 后端会同时建 Person + Account（默认口令，首次登录强制改密）+ Membership，
 * 学号已存在时返回 409 sno_exists。
 */
export function CreateMemberDialog({
  open,
  onOpenChange,
  classCode,
  className,
  onSuccess,
}: CreateMemberDialogProps) {
  const toast = useToast();
  const [values, setValues] = useState<FormValues>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setValues(EMPTY);
      setErrors({});
    }
  }, [open]);

  const setField = (key: keyof FormValues, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: '', _: '' }));
  };

  const submit = async () => {
    const next: Record<string, string> = {};
    if (!values.sno.trim()) next.sno = '请输入学号';
    else if (!SNO_RE.test(values.sno.trim())) next.sno = '学号需为 2–32 位字母或数字';
    if (!values.name.trim()) next.name = '请输入姓名';
    if (values.phone.length > 20) next.phone = '手机号最多 20 位';
    if (values.duty.length > 32) next.duty = '职务最多 32 个字符';
    if (Object.keys(next).length > 0) {
      setErrors(next);
      return;
    }

    setSubmitting(true);
    try {
      const created = await api.post<PersonItem>('/identity/persons', {
        sno: values.sno.trim(),
        name: values.name.trim(),
        gender: values.gender,
        phone: values.phone.trim() || undefined,
        classCode,
        role: values.role,
        duty: values.duty.trim() || undefined,
      });
      toast.success(`已加入 ${created.name}`, `${created.sno} · 初始口令首次登录需修改`);
      onOpenChange(false);
      onSuccess();
    } catch (err) {
      setErrors({ _: errorMessage(err, '新增失败') });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="新增成员"
      description={className ? `加入班级：${className}` : '建人 + 入班一次完成'}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button onClick={submit} loading={submitting} leftIcon={<UserPlus className="size-4" />}>
            创建并入班
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="学号" htmlFor="cp-new-sno" error={errors.sno} required>
            <Input
              id="cp-new-sno"
              value={values.sno}
              maxLength={32}
              inputMode="numeric"
              placeholder="例如 2026000104"
              invalid={Boolean(errors.sno)}
              onChange={(event) => setField('sno', event.target.value)}
            />
          </Field>
          <Field label="姓名" htmlFor="cp-new-name" error={errors.name} required>
            <Input
              id="cp-new-name"
              value={values.name}
              maxLength={64}
              invalid={Boolean(errors.name)}
              onChange={(event) => setField('name', event.target.value)}
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="性别" htmlFor="cp-new-gender">
            <Select
              id="cp-new-gender"
              value={values.gender}
              options={GENDER_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              onChange={(event) => setField('gender', event.target.value)}
            />
          </Field>
          <Field label="手机号" htmlFor="cp-new-phone" error={errors.phone} hint="可留空">
            <Input
              id="cp-new-phone"
              value={values.phone}
              maxLength={20}
              inputMode="tel"
              invalid={Boolean(errors.phone)}
              onChange={(event) => setField('phone', event.target.value)}
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="班内角色" htmlFor="cp-new-role">
            <Select
              id="cp-new-role"
              value={values.role}
              options={ROLE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              onChange={(event) => {
                const role = event.target.value;
                setValues((prev) => ({
                  ...prev,
                  role,
                  duty: role === 'class_admin' ? 'class-monitor' : role === 'class_officer' ? prev.duty || 'study-commissary' : '',
                }));
              }}
            />
          </Field>
          {/* 只有班委需要具体职务；同学和班长由角色决定，不用选 */}
          {values.role === 'class_officer' ? (
            <Field label="具体职务" htmlFor="cp-new-duty" error={errors.duty} hint="可留空，稍后再设">
              <Select
                id="cp-new-duty"
                value={values.duty}
                options={[
                  { value: '', label: '未指定' },
                  ...DUTY_PRESETS.map((o) => ({ value: o.value, label: o.label })),
                ]}
                onChange={(event) => setField('duty', event.target.value)}
              />
            </Field>
          ) : null}
        </div>

        {errors._ ? (
          <p className="rounded-[8px] bg-danger-soft px-3 py-2 text-[12px] text-danger">{errors._}</p>
        ) : null}
      </div>
    </Dialog>
  );
}
