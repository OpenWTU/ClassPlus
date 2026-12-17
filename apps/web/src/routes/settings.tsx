import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  Building2,
  Check,
  Info,
  KeyRound,
  LogOut,
  Moon,
  Palette,
  ShieldCheck,
  Smartphone,
  Sun,
  UserRound,
} from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import { ChangePasswordDialog } from '@/components/ChangePasswordDialog';
import { MyCodeCard } from '@/features/checkin/MyCodeCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Avatar } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { api, errorMessage, tokenStore } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { queryKeys } from '@/lib/query';
import { useTheme, type ThemeMode } from '@/lib/theme';
import { cn } from '@/lib/cn';
import { isNativeShell } from '@/lib/capability/host';
import { caps } from '@/lib/capability';
import { disablePush, enablePush, pushState, type PushState } from '@/lib/push';
import { copyAppLink, openApp } from '@/lib/deeplink';
import { useToast } from '@/components/ui/toast';

const ROLE_LABEL: Record<string, string> = {
  class_admin: '班长',
  class_officer: '班委',
  student: '同学',
  guest: '访客',
  platform_admin: '平台管理员',
  cross_class_admin: '跨班管理员',
};

const STATUS_LABEL: Record<string, string> = {
  active: '正常',
  suspended: '已暂停',
  left: '已离班',
};

interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  db: 'ok' | 'down';
  uptimeSec: number;
  time: string;
}

/** 构建时间：优先读 VITE_BUILD_TIME，未注入时退回 index.html 的修改时间 */
const BUILD_TIME: string = (() => {
  const injected = import.meta.env.VITE_BUILD_TIME as string | undefined;
  if (injected) return injected;
  if (typeof document !== 'undefined' && document.lastModified) {
    return new Date(document.lastModified).toLocaleString('zh-CN');
  }
  return '未知';
})();

const THEME_OPTIONS: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Smartphone },
];

/** 受保护路由：设置 `/settings`（移动端底部 Tab 的「我的」） */
export function SettingsPage() {
  /* 系统推送状态：探测一次，用户切换后刷新 */
  const [push, setPush] = useState<PushState | null>(null);
  const [pushBusy, setPushBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void pushState()
      .then((st) => {
        if (alive) setPush(st);
      })
      .catch(() => {
        if (alive) setPush({ support: 'unsupported', subscribed: false, hint: '检测失败' });
      });
    return () => {
      alive = false;
    };
  }, []);

  async function togglePush() {
    if (!push) return;

    /*
      不可用时**不能什么都不做**。
      原来开关在 `support !== 'ready'` 时是 disabled 的，而「浏览器已拒绝通知」
      是个不可逆状态（requestPermission 会立刻返回 denied，不再弹窗），
      结果就是这个开关永远点不动 —— 用户只能看到一句灰字，没有任何出路。

      现在改成：点一下 = 重新检测一次。用户去浏览器里把权限打开、或装到主屏之后，
      回来点这个按钮就能立刻生效，不用刷新整页。
    */
    if (push.support !== 'ready') {
      setPushBusy(true);
      try {
        const next = await pushState();
        setPush(next);
        if (next.support === 'ready') {
          toast.success('现在可以开启了', '再点一次这个开关');
        } else {
          toast.error('系统通知暂时不可用', next.hint);
        }
      } catch (err) {
        toast.error('检测失败', errorMessage(err));
      } finally {
        setPushBusy(false);
      }
      return;
    }

    setPushBusy(true);
    const wasOn = push.subscribed;
    try {
      const next = wasOn ? await disablePush() : await enablePush();
      setPush(next);
      /*
        必须按**返回状态**判断成败，不能按"有没有抛异常"。
        `enablePush()` 在权限被拒时是正常返回 `{subscribed:false}` 而不是抛错 ——
        原来按异常判断，结果是「明确被拒绝」的那一刻仍然弹「已开启」，
        用户以为打开了，其实一条都收不到。
      */
      if (wasOn) {
        toast.success('已关闭系统通知', '随时可以在这里改回来');
      } else if (next.subscribed) {
        toast.success('已开启系统通知', '锁屏也能收到，随时可以在这里改回来');
      } else {
        toast.error('没能开启系统通知', next.hint);
      }
    } catch (err) {
      toast.error('通知设置失败', errorMessage(err));
    } finally {
      setPushBusy(false);
    }
  }

  async function handleOpenApp() {
    const result = await openApp(window.location.pathname);
    if (result === 'opened') return;
    if (result === 'already-in-app') {
      toast.info('你已经在 App 里了', '这个按钮是给网页版用的');
      return;
    }
    if (result === 'unsupported-host') {
      toast.info('当前环境没有 App 可唤起', 'iOS 请用「添加到主屏幕」，桌面版用网页即可');
      return;
    }
    /*
      走到这里说明是 Android 浏览器且没装 App。
      不再只弹一句"没找到"，而是给安装入口 —— 否则用户会被困在这一步。
    */
    toast.info('还没装 App', '装好后再点这个按钮，或直接打开 https://classplus.example.com/download');
  }

  async function handleCopyLink() {
    const ok = await copyAppLink(window.location.pathname);
    if (ok) toast.success('链接已复制', '发到群里，装了 App 的同学会直接打开 App');
    else toast.error('复制失败', '可以手动复制地址栏');
  }

  const { user, workspaces, currentWorkspace, setWorkspace, platform, logout } = useAuth();
  const { mode, resolved, setMode } = useTheme();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [reloginOpen, setReloginOpen] = useState(false);
  const toast = useToast();

  /**
   * 原生壳信息（浏览器里为 null）。
   * 只在壳内显示「客户端版本」与「检查更新」—— 浏览器刷新即最新，
   * 摆一个点了没用的按钮比不摆更糟。
   */
  const appInfo = caps.update.appInfo();

  /**
   * 原生后台会话是否建立。
   *
   * 这一行是排障用的关键信息：未建立意味着 App 退到后台后
   * 通知轮询/到场证据/检查更新全部会静默失效，
   * 而网页本身看起来完全正常 —— 没有这一行根本无从判断。
   *
   * 用 state 而不是直接读：`adopt` 是一次网络请求（换会话），
   * 首帧时通常还没完成。直接读会在"其实马上就好"的情况下
   * 显示「未建立」，反而制造误判。
   */
  const [nativeSession, setNativeSession] = useState(() => caps.session.has());

  /**
   * 通知状态。排障用：`granted=false` 时显示具体卡在哪一步
   * （没权限 / 系统里关了），并给对应的修复按钮。
   */
  const notifyState = caps.notify.state();

  /**
   * 后台可靠性诊断。
   *
   * 排查"后台任务为什么没跑"最费时间，而系统知道原因 ——
   * Android 16 的 `getPendingJobReasons` 把它开放出来了。
   */
  const bgDiag = caps.diag.background();
  /**
   * 后台检查的判读口径（2026-12-09 重做）。
   *
   * 原来只要 WorkManager 任务带着**任意**原因就报「被挂起：…」，而一个
   * 完全正常的 15 分钟周期任务，任何时刻都至少带一条「等最小延迟到期」
   * （周期没到点）。于是设置页长期显示一条黄色警告，
   * 旁边又写着「应用分组 active（活跃）」—— 两句话互相打脸，
   * 实际上什么毛病都没有。
   *
   * 现在分三层说清楚，各层互不冒充：
   *   1. 限制：只有原生侧判定 `blocking` 的原因（分组降级/后台受限/配额/用户挂起）
   *   2. 排队：任务在等自己的约束或周期（正常，用中性色 + 「待跑」而不是「被挂起」）
   *   3. 分组：应用待机分组 / 省电 / 深度待机 —— 这是**另一层**，
   *      影响的是"系统多久才允许跑一次"，不代表任务本身出错
   */
  const bgJobs = bgDiag?.jobs?.filter((j) => j.isWorkManager) ?? [];
  const bgBlockedJob = bgJobs.find((j) => j.blocking === true);
  const bgBlocked = Boolean(bgBlockedJob);
  const bgReasonText = bgBlockedJob ? `受限：${bgBlockedJob.reasons.join('、')}` : '';
  /**
   * 优先报**周期任务**，不报一次性任务。
   *
   * 列表里同时挂着两个 WorkManager 任务：
   *   · `cp_poll_periodic` 每 15 分钟一次 —— 这才是"后台检查"要回答的东西
   *   · `cp_poll_once` 回前台时补跑一次 —— 一次性，`intervalMin=0`
   *
   * 原来取 `jobs.find(reasons.length > 0)`，命中的往往正是那个刚入队的一次性
   * 任务，于是永远显示「待跑：等最小延迟到期 · 已等 0秒」，既没有周期信息
   * （`intervalMin=0` 不会拼出"每 15 分钟"），"已等 0 秒"也只是噪音。
   */
  const bgPeriodicJob = bgJobs.find((j) => j.intervalMin > 0);
  /** 小于 30 秒的等待没有信息量（一次性补跑任务刚入队就是 0 秒） */
  const meaningfulWaited = (job: typeof bgPeriodicJob): string | undefined => {
    const values = job?.durations ? Object.values(job.durations) : [];
    const hit = values.find((v) => {
      const sec = /^(\d+)秒$/.exec(v);
      return !sec || Number(sec[1]) >= 30;
    });
    return hit;
  };
  /** 「待跑」那一行的文案：任务是自己在排队，不是故障 */
  const bgPendingText = (() => {
    if (!bgPeriodicJob) {
      /*
        没有周期任务在排队。

        只陈述"没在排队"，不断言"没注册"：刚跑完的那一瞬间它也可能不在列表里，
        断言"没注册"会变成我们刚修掉的那种误报。
      */
      return '巡检任务没在排队';
    }
    const parts = [`巡检 每 ${bgPeriodicJob.intervalMin} 分钟一次`];
    const reasons = bgPeriodicJob.reasons ?? [];
    // 「等最小延迟到期」= 周期还没到点，是本行的常态，说"下一轮未到"就够
    const onlyLatency = reasons.every((r) => r === '等最小延迟到期');
    if (reasons.length > 0) parts.push(onlyLatency ? '下一轮未到' : reasons.join('、'));
    const waited = meaningfulWaited(bgPeriodicJob);
    if (waited) parts.push(`已等 ${waited}`);
    return parts.join(' · ');
  })();
  const [sessionHealing, setSessionHealing] = useState(false);

  /**
   * 后台会话的自动修复。
   *
   * ## 为什么不能只"读一次 + 手动按钮"
   *
   * `adopt` 是一次网络请求（换会话）。首次渲染时它多半还没回来，
   * 于是界面显示「未建立」；如果那一次恰好失败（网络抖动、
   * 部署瞬间的 502），就**永远**停在「未建立」，只能靠用户手动点。
   *
   * 这里改成自动退避重试：0.8s → 2s → 4s，最多 3 次。
   * 三次仍失败才把「立即建立」按钮当作最后手段暴露出来。
   *
   * ## 为什么先 adopt 再 rebuild
   *
   * `adopt` 在**已有会话时会直接跳过**（原生侧去重），代价只有一次桥调用，
   * 几乎没有副作用。而 `rebuild` 会先清再换 —— 用在一个可能本来
   * 就好的会话上，反而是无谓的抖动。所以自动路径只走 adopt，
   * 手动按钮才走 rebuild。
   */
  useEffect(() => {
    let cancelled = false;
    let attempt = 0;
    const delays = [800, 2000, 4000];
    let timer = 0;

    const check = () => {
      if (cancelled) return;
      if (caps.session.has()) {
        setNativeSession(true);
        setSessionHealing(false);
        return;
      }
      // 还没建立：给原生一次机会（幂等，已有会话会立即返回）
      caps.session.adopt(tokenStore.access());
      attempt += 1;
      if (attempt < delays.length) {
        setSessionHealing(true);
        timer = window.setTimeout(check, delays[attempt]);
      } else {
        setSessionHealing(false);
        // 最后一轮给 adopt 留出完成时间再读一次
        timer = window.setTimeout(() => {
          if (!cancelled) setNativeSession(caps.session.has());
        }, 1500);
      }
    };

    check();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const health = useQuery({
    queryKey: queryKeys.health,
    queryFn: () => api.get<HealthResponse>('/health', { auth: false }),
    retry: 0,
    staleTime: 60_000,
  });

  const apiAddress =
    typeof window === 'undefined' ? '/api' : `${window.location.origin}/api`;

  return (
    <div className="space-y-4">
      <PageHeader
        compact
        title="设置"
        description="账号、密码、工作区与外观偏好；修改密码后需要重新登录。"
      />

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="space-y-4">
          {/* 我的签到码：学生出示、班委扫（30 秒自动轮换） */}
          <MyCodeCard />

          {/* ---------------------------- 账号 ---------------------------- */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                <UserRound className="size-4 text-fg-subtle" aria-hidden />
                账号信息
              </CardTitle>
              <Badge tone={user?.status === 'active' ? 'success' : 'warning'} dot>
                {STATUS_LABEL[user?.status ?? ''] ?? user?.status ?? '—'}
              </Badge>
            </CardHeader>

            <div className="flex items-center gap-3">
              <Avatar name={user?.name ?? '?'} size="md" />
              <div className="min-w-0">
                <p className="truncate text-[15px] font-semibold text-fg">{user?.name ?? '—'}</p>
                <p className="font-mono text-[12px] text-fg-subtle">{user?.sno ?? '—'}</p>
              </div>
              {user?.mustChangePassword ? (
                <Badge tone="warning" className="ml-auto shrink-0">
                  需修改初始密码
                </Badge>
              ) : null}
            </div>

            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[13px]">
              <dt className="text-fg-subtle">当前身份</dt>
              <dd className="text-fg">
                {currentWorkspace ? ROLE_LABEL[currentWorkspace.role] ?? currentWorkspace.role : '—'}
                {platform ? ' · 平台管理员' : ''}
              </dd>
              <dt className="text-fg-subtle">职务</dt>
              <dd className="text-fg">{currentWorkspace?.duty ?? '未设置'}</dd>
              <dt className="text-fg-subtle">可管理班务</dt>
              <dd className="text-fg">{currentWorkspace?.canManage ? '是' : '否'}</dd>
            </dl>

            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() => setPasswordOpen(true)}
                leftIcon={<KeyRound className="size-4" />}
              >
                修改密码
              </Button>
              <Button variant="ghost" onClick={() => void logout()} leftIcon={<LogOut className="size-4" />}>
                退出登录
              </Button>
            </div>
          </Card>

          {/* --------------------------- 工作区 --------------------------- */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                <Building2 className="size-4 text-fg-subtle" aria-hidden />
                我的工作区
              </CardTitle>
              <Badge tone="outline">{workspaces.length} 个</Badge>
            </CardHeader>

            {workspaces.length === 0 ? (
              <p className="text-[13px] text-fg-muted">还没有加入任何班级。请联系班长把你加入花名册。</p>
            ) : (
              <ul className="space-y-1.5">
                {workspaces.map((ws) => {
                  const active = ws.slug === currentWorkspace?.slug;
                  return (
                    <li key={ws.slug}>
                      <button
                        type="button"
                        onClick={() => setWorkspace(ws.slug)}
                        className={cn(
                          'flex min-h-[44px] w-full items-center gap-2.5 rounded-[10px] border px-2.5 py-2 text-left transition-colors',
                          active
                            ? 'border-brand/40 bg-brand-soft'
                            : 'border-border bg-surface hover:bg-surface-hover',
                        )}
                      >
                        <span
                          className={cn(
                            'flex size-8 shrink-0 items-center justify-center rounded-[8px]',
                            active ? 'bg-brand text-brand-fg' : 'bg-surface-2 text-fg-muted',
                          )}
                          aria-hidden
                        >
                          {active ? <Check className="size-4" /> : <Building2 className="size-4" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={cn('block truncate text-[13px] font-medium', active ? 'text-brand' : 'text-fg')}>
                            {ws.name}
                          </span>
                          <span className="block truncate font-mono text-[11px] text-fg-subtle">{ws.code}</span>
                        </span>
                        <Badge tone={ws.canManage ? 'brand' : 'neutral'} className="shrink-0">
                          {ROLE_LABEL[ws.role] ?? ws.role}
                        </Badge>
                        {active ? <span className="shrink-0 text-[11px] text-brand">当前</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          {/* ------------------------ 通知推送（系统推送） ------------------------ */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                <Bell className="size-4 text-fg-subtle" aria-hidden />
                系统通知
              </CardTitle>
              {push?.subscribed ? <Badge tone="success">已开启</Badge> : <Badge tone="neutral">未开启</Badge>}
            </CardHeader>

            <button
              type="button"
              role="switch"
              aria-checked={Boolean(push?.subscribed)}
              disabled={!push || pushBusy}
              onClick={() => void togglePush()}
              className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[10px] border border-border bg-surface px-3 py-2 text-left transition-colors hover:bg-surface-hover disabled:opacity-60"
            >
              <span className="flex flex-col gap-0.5">
                <span className="text-[13px] font-medium text-fg">
                  {push?.subscribed
                    ? '关掉系统通知'
                    : push && push.support !== 'ready'
                      ? '重新检测'
                      : '开启系统通知'}
                </span>
                <span className="text-[11px] text-fg-subtle">{push?.hint ?? '正在检测…'}</span>
              </span>
              <span
                className={cn(
                  'relative h-6 w-11 shrink-0 rounded-full transition-colors',
                  push?.subscribed ? 'bg-brand' : 'border border-border bg-surface-2',
                )}
                aria-hidden
              >
                <span
                  className={cn(
                    'absolute top-0.5 size-5 rounded-full bg-surface shadow-card transition-all',
                    push?.subscribed ? 'left-[1.375rem]' : 'left-0.5',
                  )}
                />
              </span>
            </button>

            {/*
              不可用时给一条**常驻**提示，别只靠 toast。

              toast 弹出后 4 秒就消失，而这条卡住的点恰恰是"用户不知道下一步做什么"——
              等他想看清楚，提示已经没了，观感就是"点了没反应"。
              所以这里把原因和动作固定在卡片里，直到状态变成可开启为止。
            */}
            {push && push.support !== 'ready' ? (
              <div className="mt-2 rounded-[10px] border border-warning/30 bg-warning/10 px-3 py-2">
                <p className="text-[11px] leading-relaxed text-fg">
                  {push.support === 'not-installed'
                    ? '这台设备要先「分享 → 添加到主屏幕」，再从主屏图标打开，才能收系统通知。'
                    : push.support === 'denied'
                      ? '浏览器已经拦下了本站的通知。按上面那行提示去站点设置里改成「允许」，再点一次开关。'
                      : push.support === 'server-disabled'
                        ? '服务端还没配置推送密钥，暂时开不了 —— 这不是你的设置问题。'
                        : '当前环境发不出系统通知。壳内（App 里）由原生通道接管；浏览器里则取决于推送服务能否连通。'}
                </p>
                <p className="mt-1 text-[11px] text-fg-subtle">{push.hint}</p>
              </div>
            ) : null}

            {/*
              链接一栏：这是「网页调用 App」的入口。
              复制出来的是 https 形式（群里发得出去），
              点「在 App 中打开」才用 classplus:// 唤起。
            */}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {/*
                「在 App 中打开」只在**真的能唤起**的宿主显示。
                壳内显示它等于让用户点一个必然失败的按钮（还会弹"没找到 App"），
                iOS 上更是压根没有这个 App —— 这两处直接不渲染。
              */}
              {!isNativeShell(caps.host.kind) &&
              caps.host.kind !== 'ios_pwa' &&
              caps.host.kind !== 'ios_safari' &&
              caps.host.kind !== 'ipad' ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9"
                  onClick={() => void handleOpenApp()}
                >
                  在 App 中打开本页
                </Button>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                className="h-9"
                onClick={() => void handleCopyLink()}
              >
                复制分享链接
              </Button>
            </div>
          </Card>

          {/* ---------------------------- 外观 ---------------------------- */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                <Palette className="size-4 text-fg-subtle" aria-hidden />
                外观
              </CardTitle>
              <Badge tone="neutral">{resolved === 'dark' ? '深色' : '浅色'}</Badge>
            </CardHeader>

            {/* 暗色模式开关：直接接基座 useTheme，暗色靠 .dark 类 + token */}
            <button
              type="button"
              role="switch"
              aria-checked={resolved === 'dark'}
              onClick={() => setMode(resolved === 'dark' ? 'light' : 'dark')}
              className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[10px] border border-border bg-surface px-3 py-2 text-left transition-colors hover:bg-surface-hover"
            >
              <span className="flex items-center gap-2">
                {resolved === 'dark' ? (
                  <Moon className="size-4 text-brand" aria-hidden />
                ) : (
                  <Sun className="size-4 text-warning" aria-hidden />
                )}
                <span className="text-[13px] font-medium text-fg">暗色模式</span>
              </span>
              <span
                className={cn(
                  'relative h-6 w-11 shrink-0 rounded-full transition-colors',
                  resolved === 'dark' ? 'bg-brand' : 'bg-surface-2 border border-border',
                )}
                aria-hidden
              >
                <span
                  className={cn(
                    'absolute top-0.5 size-5 rounded-full bg-surface shadow-card transition-all',
                    resolved === 'dark' ? 'left-[1.375rem]' : 'left-0.5',
                  )}
                />
              </span>
            </button>

            <div className="mt-2 grid grid-cols-3 gap-1.5">
              {THEME_OPTIONS.map((option) => {
                const Icon = option.icon;
                const active = mode === option.value;
                return (
                  <Button
                    key={option.value}
                    variant={active ? 'soft' : 'outline'}
                    size="sm"
                    className="min-h-[44px] flex-col gap-0.5 py-1.5"
                    onClick={() => setMode(option.value)}
                    aria-pressed={active}
                  >
                    <Icon className="size-3.5" aria-hidden />
                    <span className="text-[11px]">{option.label}</span>
                  </Button>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-fg-subtle">
              偏好保存在本机（localStorage），与账号无关；「跟随系统」会随系统深色设置自动切换。
            </p>
          </Card>

          {/* ---------------------------- 关于 ---------------------------- */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                <Info className="size-4 text-fg-subtle" aria-hidden />
                关于
              </CardTitle>
              <Badge tone={health.data?.ok ? 'success' : health.isError ? 'danger' : 'neutral'} dot>
                {health.data?.ok ? 'API 正常' : health.isError ? 'API 异常' : '检测中'}
              </Badge>
            </CardHeader>

            <dl className="space-y-2 text-[13px]">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-fg-subtle">版本</dt>
                <dd className="font-mono text-fg">
                  {health.isLoading ? <Skeleton className="h-4 w-16" /> : (health.data?.version ?? '—')}
                </dd>
              </div>

              {/*
                App 版本与更新入口。
                只在原生壳里显示 —— 浏览器里"检查更新"没有意义（刷新就是最新），
                显示一个点了没用的按钮比不显示更糟。
              */}
              {appInfo ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-fg-subtle">客户端</dt>
                    <dd className="font-mono text-[12px] text-fg">
                      App {appInfo.versionName}（{appInfo.versionCode}）
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <dt className="shrink-0 text-fg-subtle">通知</dt>
                    <dd className="min-w-0 text-right">
                      {notifyState.granted ? (
                        <span className="text-success">可以收到</span>
                      ) : (
                        <div className="flex flex-col items-end gap-1">
                          <span className="text-warning">{notifyState.reason ?? '收不到通知'}</span>
                          {/*
                            两种情况修复路径不同：
                              · 没权限 → 再请求一次系统授权（会弹框）
                              · 有权限但系统里关了 → 只能跳系统设置
                          */}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              if (notifyState.permission === false) {
                                caps.notify.request();
                                return;
                              }
                              caps.openSettings('notify');
                            }}
                          >
                            {notifyState.permission === false ? '请求授权' : '去系统设置'}
                          </Button>
                        </div>
                      )}
                    </dd>
                  </div>

                  <div className="flex items-start justify-between gap-2">
                    <dt className="shrink-0 text-fg-subtle">后台检查</dt>
                    <dd className="min-w-0 text-right">
                      {bgDiag ? (
                        <div className="flex flex-col items-end gap-0.5 text-[12px]">
                          <span className={bgBlocked ? 'text-warning' : 'text-success'}>
                            {bgBlocked ? bgReasonText : '没有被系统限制'}
                          </span>
                          {/*
                            第二行只在"任务在排队"时出现，用中性色 ——
                            它讲的是任务自己的排期（周期没到点、等网络），
                            不是系统在压它。写成「被挂起」会让人以为坏了。
                          */}
                          {bgPendingText ? (
                            <span className="text-[11px] text-fg-subtle">{bgPendingText}</span>
                          ) : null}
                          <span className="text-[11px] text-fg-subtle">
                            应用分组 {bgDiag.standbyBucket}
                            {bgDiag.powerSaveMode ? ' · 省电模式' : ''}
                            {bgDiag.deviceIdle ? ' · 深度待机' : ''}
                            {bgDiag.backgroundRestricted ? ' · 后台受限' : ''}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[12px] text-fg-subtle">仅安卓 App 内可见</span>
                      )}
                    </dd>
                  </div>

                  <div className="flex items-start justify-between gap-2">
                    <dt className="shrink-0 text-fg-subtle">强通知</dt>
                    <dd className="min-w-0 text-right">
                      {notifyState.liveSupported && notifyState.promotedAllowed ? (
                        <span className="text-success">签到窗口会置顶显示</span>
                      ) : (
                        <span className="text-fg-subtle">
                          {!notifyState.liveSupported
                            ? `当前系统不支持（Android ${notifyState.sdk ?? '?'}）`
                            : '系统里关掉了本应用的强通知'}
                        </span>
                      )}
                    </dd>
                  </div>

                  <div className="flex items-start justify-between gap-2">
                    <dt className="shrink-0 text-fg-subtle">后台会话</dt>
                    <dd className="min-w-0 text-right">
                      {nativeSession ? (
                        <span className="text-success">已建立</span>
                      ) : (
                        <div className="flex flex-col items-end gap-1">
                          <span className="text-warning">
                            {sessionHealing ? '正在自动建立…' : '未建立（通知可能不推送）'}
                          </span>
                          {/*
                            手动重建入口。
                            正常情况下启动时就会自动建立，这个按钮是排障用的：
                            · 本地有 refresh 但服务端已失效（在别的设备点了退出所有设备）
                            · 或者自动接管那次恰好网络失败
                          */}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              const r = caps.session.rebuild(tokenStore.access());
                              if (!r.handed) {
                                toast.error(r.reason ?? '无法建立后台会话');
                                return;
                              }
                              toast.success('正在建立后台会话');
                              window.setTimeout(() => setNativeSession(caps.session.has()), 1500);
                            }}
                          >
                            立即建立
                          </Button>
                        </div>
                      )}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-fg-subtle">应用更新</dt>
                    <dd>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          /**
                           * `manual=true` 让壳给出明确回应：
                           * 有新版本 → Toast + 通知 + 开始下载
                           * 已是最新 → Toast「已是最新版本」
                           * 没有这一步，用户点了按钮毫无反馈，会以为坏了。
                           */
                          const r = caps.update.check(true);
                          if (!r.supported) toast.error('当前环境不支持应用内更新');
                        }}
                      >
                        检查更新
                      </Button>
                    </dd>
                  </div>
                </>
              ) : null}
              <div className="flex items-center justify-between gap-2">
                <dt className="text-fg-subtle">服务</dt>
                <dd className="truncate font-mono text-[12px] text-fg">{health.data?.service ?? 'ClassPlus API'}</dd>
              </div>
              <div className="flex items-start justify-between gap-2">
                <dt className="shrink-0 text-fg-subtle">API 地址</dt>
                <dd className="min-w-0 break-all text-right font-mono text-[12px] text-fg">{apiAddress}</dd>
              </div>
              <div className="flex items-start justify-between gap-2">
                <dt className="shrink-0 text-fg-subtle">构建时间</dt>
                <dd className="min-w-0 break-all text-right font-mono text-[12px] text-fg">{BUILD_TIME}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-fg-subtle">数据库</dt>
                <dd className={health.data?.db === 'ok' ? 'text-success' : 'text-fg-muted'}>
                  {health.data?.db === 'ok' ? '已连接' : health.isLoading ? '检测中' : '不可用'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-fg-subtle">运行模式</dt>
                <dd className="text-fg">{import.meta.env.PROD ? '生产' : '开发'}</dd>
              </div>
            </dl>

            <p className="mt-3 flex items-start gap-1.5 rounded-[8px] bg-surface-2 px-2.5 py-2 text-[11px] leading-relaxed text-fg-subtle">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                密码修改走 <code className="font-mono">POST /api/auth/password</code>
                ；改完之后当前会话仍有效，但为安全起见建议重新登录。
              </span>
            </p>
          </Card>
        </div>
      </div>

      {/* 修改密码：复用基座组件 */}
      <ChangePasswordDialog
        open={passwordOpen}
        onOpenChange={setPasswordOpen}
        onSuccess={() => setReloginOpen(true)}
      />

      {/* 改密后提示重新登录 */}
      <Dialog
        open={reloginOpen}
        onOpenChange={setReloginOpen}
        title="密码已更新"
        description="请使用新密码重新登录，以免在其它设备上留下旧会话。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setReloginOpen(false)}>
              稍后
            </Button>
            <Button
              onClick={() => {
                setReloginOpen(false);
                void logout();
              }}
              leftIcon={<LogOut className="size-4" />}
            >
              立即重新登录
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-muted">
          下次登录请使用刚设置的新密码；如果忘记了，需要联系班长在后台重置。
        </p>
      </Dialog>
    </div>
  );
}
