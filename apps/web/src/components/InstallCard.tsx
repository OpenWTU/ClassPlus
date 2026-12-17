/**
 * 「把 ClassPlus 装到桌面」卡片（`W-W-09` / `W-W-10`）。
 *
 * ## 什么时候渲染
 *
 * 三条与：
 *  1. 有可用的安装路径：
 *     · Android/桌面 Chrome → 已捕获 `beforeinstallprompt`
 *     · iOS → 只能给图文指引（`needsIosInstallGuide()`）
 *  2. 用户**够格**了：完成过 1 次签到，或浏览过 ≥2 个路由
 *  3. 用户没说过"以后再说"（拒绝后 7 天内不再提）
 *
 * 首屏绝不弹 —— 那是最招人烦的 PWA 反模式。放在工作台底部，
 * 用户往下划才看到，不挡任何主流程。
 *
 * ## 为什么 iOS 用不同的文案
 *
 * iOS 没有 `beforeinstallprompt`，装到桌面只能手动：
 * 「分享」→「添加到主屏幕」。所以这里给的是步骤说明而不是按钮。
 */

import { useEffect, useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  dismissInstall,
  installEligible,
  needsIosInstallGuide,
  onInstallAvailable,
  onInstallEligible,
  promptInstall,
} from '@/lib/pwa/register';
import { useToast } from '@/components/ui/toast';

export function InstallCard() {
  const toast = useToast();
  const [eligible, setEligible] = useState(installEligible());
  const [ios, setIos] = useState(() => needsIosInstallGuide());
  const [hiding, setHiding] = useState(false);

  useEffect(() => {
    setIos(needsIosInstallGuide());
    const offA = onInstallAvailable(() => setEligible(installEligible()));
    const offB = onInstallEligible(() => setEligible(installEligible()));
    return () => {
      offA();
      offB();
    };
  }, []);

  // 够格且当前宿主有安装路径（Chrome 的一键安装 / iOS 的图文指引）才渲染
  if (!eligible) return null;
  if (hiding) return null;

  const onInstall = async () => {
    const r = await promptInstall();
    if (r === 'accepted') {
      toast.success('已添加', '可以从桌面图标直接打开 ClassPlus 了');
      setHiding(true);
    } else if (r === 'unavailable') {
      toast.info('这个浏览器不支持一键安装', ios ? undefined : '可以用浏览器菜单里的「添加到主屏幕」');
    }
  };

  const onDismiss = () => {
    dismissInstall();
    setHiding(true);
  };

  return (
    <Card padding="sm" className="relative">
      <button
        type="button"
        onClick={onDismiss}
        aria-label="以后再说"
        className="absolute right-2 top-2 rounded-md p-1 text-fg-subtle hover:bg-surface-hover"
      >
        <X className="size-3.5" aria-hidden />
      </button>

      <div className="flex items-start gap-3 pr-6">
        <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-brand-soft text-brand">
          {ios ? <Share className="size-4.5" aria-hidden /> : <Download className="size-4.5" aria-hidden />}
        </span>

        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-fg">把 ClassPlus 装到桌面</p>
          {ios ? (
            <p className="mt-1 text-[12px] leading-relaxed text-fg-muted">
              点底部「分享」按钮 →「添加到主屏幕」。装好后能像 App 一样全屏打开，
              iPhone 上还能收到通知。
            </p>
          ) : (
            <p className="mt-1 text-[12px] leading-relaxed text-fg-muted">
              装到桌面后不用每次输网址，打开更快，也能收到通知。
            </p>
          )}

          {!ios ? (
            <div className="mt-2 flex items-center gap-2">
              <Button size="sm" onClick={onInstall}>
                装到桌面
              </Button>
              <Button size="sm" variant="ghost" onClick={onDismiss}>
                以后再说
              </Button>
            </div>
          ) : (
            <div className="mt-2">
              <Button size="sm" variant="outline" onClick={onDismiss}>
                知道了
              </Button>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
