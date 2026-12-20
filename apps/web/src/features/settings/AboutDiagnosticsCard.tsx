import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Info, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { api, tokenStore } from '@/lib/api';
import { caps } from '@/lib/capability';
import { queryKeys } from '@/lib/query';

interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  db: 'ok' | 'down';
  uptimeSec: number;
  time: string;
}

const BUILD_TIME: string = (() => {
  const injected = import.meta.env.VITE_BUILD_TIME as string | undefined;
  if (injected) return injected;
  if (typeof document !== 'undefined' && document.lastModified) {
    return new Date(document.lastModified).toLocaleString('zh-CN');
  }
  return '未知';
})();

export function AboutDiagnosticsCard() {
  const toast = useToast();
  const appInfo = caps.update.appInfo();
  const [nativeSession, setNativeSession] = useState(() => caps.session.has());
  const [sessionHealing, setSessionHealing] = useState(false);

  const notifyState = caps.notify.state();
  const bgDiag = caps.diag.background();
  const bgJobs = bgDiag?.jobs?.filter((j) => j.isWorkManager) ?? [];
  const bgBlockedJob = bgJobs.find((j) => j.blocking === true);
  const bgBlocked = Boolean(bgBlockedJob);
  const bgReasonText = bgBlockedJob ? `受限：${bgBlockedJob.reasons.join('、')}` : '';
  const bgPeriodicJob = bgJobs.find((j) => j.intervalMin > 0);

  const meaningfulWaited = (job: typeof bgPeriodicJob): string | undefined => {
    const values = job?.durations ? Object.values(job.durations) : [];
    return values.find((v) => {
      const sec = /^(\d+)秒$/.exec(v);
      return !sec || Number(sec[1]) >= 30;
    });
  };

  const bgPendingText = (() => {
    if (!bgPeriodicJob) return '巡检任务没在排队';
    const parts = [`巡检 每 ${bgPeriodicJob.intervalMin} 分钟一次`];
    const reasons = bgPeriodicJob.reasons ?? [];
    const onlyLatency = reasons.every((r) => r === '等最小延迟到期');
    if (reasons.length > 0) parts.push(onlyLatency ? '下一轮未到' : reasons.join('、'));
    const waited = meaningfulWaited(bgPeriodicJob);
    if (waited) parts.push(`已等 ${waited}`);
    return parts.join(' · ');
  })();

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
      caps.session.adopt(tokenStore.access());
      attempt += 1;
      if (attempt < delays.length) {
        setSessionHealing(true);
        timer = window.setTimeout(check, delays[attempt]);
      } else {
        setSessionHealing(false);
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
  );
}
