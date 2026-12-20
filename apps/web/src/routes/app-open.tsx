import { ExternalLink, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Card } from '@/components/ui';
import { host } from '@/lib/capability/host';
import { intentLink } from '@/lib/deeplink';

/**
 * `/app/*` —— 深链网页兜底页（全端响应式重构版）：
 * Android 浏览器立刻通过 `intent://` 唤起 App；1.2 秒内未跳走自动回落网页，并提供手动直达按钮。
 */
export function AppOpenPage() {
  const [gaveUp, setGaveUp] = useState(false);
  const [innerPath, setInnerPath] = useState('/');

  useEffect(() => {
    const { pathname, search, hash } = window.location;
    const inner = `${pathname.replace(/^\/app/, '') || '/'}${search}${hash}`;
    setInnerPath(inner);
    const kind = host().kind;

    if (kind !== 'android_browser') {
      window.location.replace(inner);
      return;
    }

    window.location.href = intentLink(inner);

    const timer = window.setTimeout(() => {
      setGaveUp(true);
      window.location.replace(inner);
    }, 1200);

    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="grid min-h-dvh place-items-center bg-bg px-4 py-8">
      <Card className="w-full max-w-sm text-center">
        <div className="flex flex-col items-center gap-3 py-2">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-brand-soft text-brand">
            <Smartphone className="size-6" aria-hidden />
          </span>
          <div className="space-y-1">
            <h1 className="text-[16px] font-semibold text-fg">
              {gaveUp ? '正在打开网页版…' : '正在唤起 ClassPlus 客户端…'}
            </h1>
            <p className="text-[12.5px] leading-relaxed text-fg-muted">
              若设备未安装客户端或未自动跳转，可直接继续使用网页版。
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="mt-1"
            rightIcon={<ExternalLink className="size-3.5" />}
            onClick={() => window.location.replace(innerPath)}
          >
            直接进入网页版
          </Button>
        </div>
      </Card>
    </div>
  );
}
