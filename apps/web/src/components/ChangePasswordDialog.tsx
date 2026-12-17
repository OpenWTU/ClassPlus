import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { changePasswordFormSchema, fieldErrors } from '@/lib/schemas';
import { api, errorMessage, tokenStore } from '@/lib/api';
import { Button, Dialog, Field, Input, useToast } from './ui';

export interface ChangePasswordDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 已知原密码时预填（登录后强制改密场景） */
  defaultOldPassword?: string;
  /** 不可关闭（首次登录 mustChangePassword） */
  forced?: boolean;
  onSuccess?: () => void;
}

/**
 * 修改密码对话框：`POST /api/auth/password`
 * 登录后 `mustChangePassword=true` 时以 forced 模式弹出。
 */
export function ChangePasswordDialog({
  open,
  onOpenChange,
  defaultOldPassword = '',
  forced = false,
  onSuccess,
}: ChangePasswordDialogProps) {
  const toast = useToast();
  const { refreshMe } = useAuth();
  const [values, setValues] = useState({
    oldPassword: defaultOldPassword,
    newPassword: '',
    confirmPassword: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  // 对话框常驻挂载（open 切换），需要把登录时输入的密码同步进"原密码"
  useEffect(() => {
    if (!open || !defaultOldPassword) return;
    setValues((prev) => (prev.oldPassword ? prev : { ...prev, oldPassword: defaultOldPassword }));
  }, [open, defaultOldPassword]);

  const setField = (key: keyof typeof values) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setValues((prev) => ({ ...prev, [key]: event.target.value }));
    setErrors((prev) => ({ ...prev, [key]: '', _: '' }));
  };

  const submit = async () => {
    const parsed = changePasswordFormSchema.safeParse(values);
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setSubmitting(true);
    try {
      /**
       * 把当前 refreshToken 一起传：服务端会吊销**其它设备**的会话，
       * 只保留这一条（丢手机时改密码就是自救第一步）。
       * 不传的话服务端会把所有会话全踢，包括自己 ——
       * 表现是「改完密码立刻被要求重新登录」。
       */
      const r = await api.post<{ ok: true; revokedSessions?: number }>('/auth/password', {
        oldPassword: parsed.data.oldPassword,
        newPassword: parsed.data.newPassword,
        refreshToken: tokenStore.refresh() ?? undefined,
      });
      const n = r?.revokedSessions ?? 0;
      toast.success(
        '密码已更新',
        n > 0 ? `已退出其它 ${n} 台设备` : undefined,
      );
      await refreshMe();
      onOpenChange(false);
      onSuccess?.();
    } catch (err) {
      setErrors({ _: errorMessage(err, '修改密码失败') });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={forced ? '请先修改初始密码' : '修改密码'}
      description={
        forced ? '为了账号安全，首次登录需要设置新密码后再继续使用。' : '修改后需要重新登录吗？不需要，当前会话保持有效。'
      }
      dismissible={!forced}
      footer={
        <>
          {!forced ? (
            <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
              取消
            </Button>
          ) : null}
          <Button onClick={submit} loading={submitting}>
            确认修改
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="原密码" htmlFor="cp-old-password" error={errors.oldPassword} required>
          <Input
            id="cp-old-password"
            type="password"
            autoComplete="current-password"
            value={values.oldPassword}
            onChange={setField('oldPassword')}
            invalid={Boolean(errors.oldPassword)}
            placeholder="请输入当前密码"
          />
        </Field>
        <Field
          label="新密码"
          htmlFor="cp-new-password"
          error={errors.newPassword}
          hint="至少 8 位，建议字母 + 数字组合"
          required
        >
          <Input
            id="cp-new-password"
            type="password"
            autoComplete="new-password"
            value={values.newPassword}
            onChange={setField('newPassword')}
            invalid={Boolean(errors.newPassword)}
            placeholder="请输入新密码"
          />
        </Field>
        <Field label="确认新密码" htmlFor="cp-confirm-password" error={errors.confirmPassword} required>
          <Input
            id="cp-confirm-password"
            type="password"
            autoComplete="new-password"
            value={values.confirmPassword}
            onChange={setField('confirmPassword')}
            invalid={Boolean(errors.confirmPassword)}
            placeholder="再次输入新密码"
          />
        </Field>
        {errors._ ? (
          <p className="rounded-[8px] bg-danger-soft px-3 py-2 text-[12px] text-danger">{errors._}</p>
        ) : null}
      </div>
    </Dialog>
  );
}
