import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { caps } from '@/lib/capability';
import { isNativeShell } from '@/lib/capability/host';
import { cn } from '@/lib/cn';
import { copyAppLink, openApp } from '@/lib/deeplink';
import { disablePush, enablePush, pushState, type PushState } from '@/lib/push';

export function PushSettingsCard() {
  const toast = useToast();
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
    toast.info('还没装 App', '装好后再点这个按钮，或直接打开 https://classplus.example.com/download');
  }

  async function handleCopyLink() {
    const ok = await copyAppLink(window.location.pathname);
    if (ok) toast.success('链接已复制', '发到群里，装了 App 的同学会直接打开 App');
    else toast.error('复制失败', '可以手动复制地址栏');
  }

  return (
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

      <div className="mt-2 flex flex-wrap items-center gap-2">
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
  );
}
