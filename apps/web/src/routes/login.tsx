import { Navigate, useNavigate } from '@tanstack/react-router';
import { ExternalLink, Eye, EyeOff, GraduationCap, KeyRound, LoaderCircle, Moon, ShieldCheck, Sun, UserRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { ChangePasswordDialog } from '@/components/ChangePasswordDialog';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/input';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/lib/auth';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { fieldErrors, loginFormSchema } from '@/lib/schemas';
import { useTheme } from '@/lib/theme';
import {
  clearLoginRedirect,
  primeScanFromPath,
  readLoginRedirect,
  saveLoginRedirect,
  waitForScanFromPath,
} from '@/features/checkin/scanLanding';

/** 公开路由：/login */
export function LoginPage() {
  const { login, adoptTokens, status, isAuthenticated, user } = useAuth();
  const [ssoEnabled, setSsoEnabled] = useState(false);
  const [ssoNote, setSsoNote] = useState('');
  const { resolved, toggle } = useTheme();
  const navigate = useNavigate();

  /**
   * 登录成功后的回跳地址：来自登录守卫带的 `?redirect=` 或 sessionStorage
   * （SSO 整页跳转也能找回）。只允许站内路径，防止开放重定向。
   */
  const [redirectTo] = useState(() =>
    typeof window === 'undefined' ? '/' : readLoginRedirect(),
  );
  const leavingRef = useRef(false);

  const finishLogin = useCallback(async () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    try {
      if (redirectTo !== '/') {
        // 等落地票据交换完再整页跳回；登录后 /checkin 会直接用票据自动提交，无需再扫码
        await waitForScanFromPath(redirectTo, 1500);
        clearLoginRedirect();
        window.location.replace(redirectTo);
      } else {
        clearLoginRedirect();
        void navigate({ to: '/' });
      }
    } catch {
      leavingRef.current = false;
    }
  }, [navigate, redirectTo]);

  // 登录页一打开也为回跳地址里的扫码落地提前换票（AppShell 调用失败/直接刷新时的兜底）
  useEffect(() => {
    if (redirectTo !== '/') primeScanFromPath(redirectTo);
  }, [redirectTo]);

  const [values, setValues] = useState({ sno: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [gate, setGate] = useState(false);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  // SSO：探测可用性 + 接管回调带回的令牌（token 放在 URL fragment，不会发给服务器）
  useEffect(() => {
    void api
      .get<{ enabled: boolean }>('/auth/oidc/status', { auth: false, skipRefresh: true })
      .then((r) => setSsoEnabled(Boolean(r?.enabled)))
      .catch(() => setSsoEnabled(false));
  }, []);

  useEffect(() => {
    const raw = window.location.hash.replace(/^#/, '');
    if (!raw) return;
    const params = new URLSearchParams(raw);
    const err = params.get('sso_error');
    const access = params.get('access');
    const refresh = params.get('refresh');
    if (!err && !access) return;
    window.history.replaceState(null, '', window.location.pathname);
    if (err) {
      setSsoNote(err);
      return;
    }
    if (access && refresh) {
      setSubmitting(true);
      void adoptTokens(access, refresh)
        .then(() => finishLogin())
        .catch((e) => setSsoNote(e instanceof ApiError ? e.message : '第三方登录失败'))
        .finally(() => setSubmitting(false));
    }
  }, [adoptTokens, finishLogin]);

  // 已登录且有回跳地址（如密码登录后 status 先刷新）→ 等票据就绪后整页跳回
  useEffect(() => {
    if (status === 'authenticated' && isAuthenticated && !gate && redirectTo !== '/') {
      void finishLogin();
    }
  }, [status, isAuthenticated, gate, redirectTo, finishLogin]);

  // 已登录（且不在强制改密流程中）直接进工作台；有回跳地址时由上面的 effect 负责跳转
  if (status === 'authenticated' && isAuthenticated && !gate) {
    if (redirectTo !== '/') return null;
    return <Navigate to="/" replace />;
  }

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');
    const parsed = loginFormSchema.safeParse(values);
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      return;
    }
    setErrors({});
    setSubmitting(true);
    // 先锁住"已登录就跳走"的守卫：否则 provider 里的 status 一变成 authenticated
    // 就会在这里 setGate 之前触发 <Navigate to="/" />，把强制改密流程吞掉。
    setGate(true);
    try {
      const result = await login(parsed.data);
      if (result.mustChangePassword) {
        setPasswordDialogOpen(true);
      } else {
        setGate(false);
        void finishLogin();
      }
    } catch (err) {
      setGate(false);
      setFormError(errorMessage(err, '登录失败，请检查学号与密码'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid min-h-screen grid-cols-1 bg-bg lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] [&>*]:min-w-0">
      {/* 品牌侧 */}
      {/* 品牌侧固定用深学院蓝（不随主题翻转），保证白字对比度 ≥ WCAG AA */}
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-[hsl(221_83%_36%)] p-10 text-white lg:flex">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-25"
          style={{
            backgroundImage:
              'radial-gradient(circle at 20% 20%, hsl(199 89% 48% / 0.75), transparent 45%), radial-gradient(circle at 80% 70%, hsl(221 83% 65% / 0.8), transparent 50%)',
          }}
        />
        <div className="relative">
          <div className="flex items-center gap-2">
            <span className="flex size-9 items-center justify-center rounded-[10px] bg-white/15">
              <GraduationCap className="size-5" aria-hidden />
            </span>
            <div>
              <p className="text-[15px] font-semibold leading-tight">ClassPlus</p>
              <p className="text-[11px] leading-tight text-white/70">班级站群</p>
            </div>
          </div>
        </div>
        <div className="relative max-w-md space-y-3">
          <h1 className="text-[26px] font-semibold leading-snug text-white">
            一个班级一站点，
            <br />
            签到、报名、积分、文件一处搞定。
          </h1>
          <p className="text-[13px] leading-relaxed text-white/75">
            学院统一身份，按工作区隔离数据。班委管班务，同学看自己的事。
          </p>
          <ul className="space-y-1.5 pt-2 text-[12px] text-white/70">
            <li className="flex items-center gap-1.5">
              <ShieldCheck className="size-3.5" aria-hidden /> 班委/班长分级授权
            </li>
            <li className="flex items-center gap-1.5">
              <ShieldCheck className="size-3.5" aria-hidden /> 扫码 / 定位双签到方式
            </li>
            <li className="flex items-center gap-1.5">
              <ShieldCheck className="size-3.5" aria-hidden /> 积分结算可追溯
            </li>
          </ul>
        </div>
        <p className="relative text-[11px] text-white/50">
          © {new Date().getFullYear()} ClassPlus · 学院班级站群系统
        </p>
      </aside>

      {/* 表单侧 */}
      <main className="relative flex items-center justify-center px-4 py-10 sm:px-8">
        <button
          type="button"
          onClick={toggle}
          aria-label="切换深浅色"
          className="absolute right-4 top-4 rounded-[10px] p-2 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {resolved === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </button>

        <div className="w-full max-w-sm rounded-2xl border border-border bg-surface p-6 shadow-card lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none">
          <div className="mb-6 flex items-center gap-2 lg:hidden">
            <span className="flex size-9 items-center justify-center rounded-[10px] bg-brand text-brand-fg">
              <GraduationCap className="size-5" aria-hidden />
            </span>
            <div>
              <p className="text-[15px] font-semibold leading-tight text-fg">ClassPlus</p>
              <p className="text-[11px] leading-tight text-fg-subtle">班级站群</p>
            </div>
          </div>

          <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-fg">登录</h1>
          <p className="mt-1 text-[13px] text-fg-muted">使用学号与密码登录，首次登录需修改初始密码。</p>

          <form className="mt-6 space-y-3" onSubmit={onSubmit} noValidate>
            <Field label="学号" htmlFor="sno" error={errors.sno} required>
              <Input
                id="sno"
                name="sno"
                autoComplete="username"
                inputMode="text"
                placeholder="例如 2023010101"
                leftSlot={<UserRound className="size-4" />}
                value={values.sno}
                invalid={Boolean(errors.sno)}
                onChange={(e) => {
                  setValues((prev) => ({ ...prev, sno: e.target.value }));
                  setErrors((prev) => ({ ...prev, sno: '' }));
                  setFormError('');
                }}
              />
            </Field>

            <Field label="密码" htmlFor="password" error={errors.password} required>
              <Input
                id="password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="请输入密码"
                leftSlot={<KeyRound className="size-4" />}
                rightSlot={
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="rounded-md p-1 text-fg-subtle transition-colors hover:text-fg"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  >
                    {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                }
                value={values.password}
                invalid={Boolean(errors.password)}
                onChange={(e) => {
                  setValues((prev) => ({ ...prev, password: e.target.value }));
                  setErrors((prev) => ({ ...prev, password: '' }));
                  setFormError('');
                }}
              />
            </Field>

            {formError ? (
              <p
                role="alert"
                className="rounded-[10px] border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] leading-relaxed text-danger"
              >
                {formError}
              </p>
            ) : null}

            <Button type="submit" size="lg" block loading={submitting} className="mt-1">
              {submitting ? '登录中…' : '登录'}
            </Button>
          </form>

          {ssoEnabled ? (
            <div className="mt-3 space-y-2">
              <div className="flex items-center gap-2">
                <span className="h-px flex-1 bg-border" />
                <span className="text-[11px] text-fg-subtle">或</span>
                <span className="h-px flex-1 bg-border" />
              </div>
              <Button
                type="button"
                variant="secondary"
                size="lg"
                block
                onClick={() => {
                  // 整页跳到身份提供方前先把回跳地址/扫码落地存进本标签页
                  saveLoginRedirect(redirectTo);
                  if (redirectTo !== '/') primeScanFromPath(redirectTo);
                  window.location.href = '/api/auth/oidc/authorize';
                }}
              >
                <ExternalLink className="size-4" aria-hidden />
                使用 Casdoor 统一身份登录
              </Button>
            </div>
          ) : null}

          {ssoNote ? (
            <p className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-[12px] text-danger">{ssoNote}</p>
          ) : null}

          <p className="mt-4 flex items-center gap-1.5 text-[11px] text-fg-subtle">
            <LoaderCircle className={cn('size-3', submitting ? 'animate-cp-spin' : 'opacity-0')} aria-hidden />
            忘记密码请联系班长或平台管理员重置。
          </p>

          {user ? <p className="mt-2 text-[11px] text-fg-subtle">当前会话：{user.name}</p> : null}
        </div>
      </main>

      <ChangePasswordDialog
        open={passwordDialogOpen}
        onOpenChange={(open) => {
          setPasswordDialogOpen(open);
          if (!open && gate) {
            // 关闭强制改密对话框即回到登录页（会话仍有效，但页面保持可用）
            setGate(false);
          }
        }}
        defaultOldPassword={values.password}
        forced
        onSuccess={() => {
          setGate(false);
          void finishLogin();
        }}
      />
    </div>
  );
}
