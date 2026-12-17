/**
 * 新版本提示条（`W-O-03` / `W-W-07`）。
 *
 * ## 为什么要做这个条
 *
 * `index.html` 是 no-cache，但 `index-<hash>.js` 是 immutable 长缓存。
 * 部署新版本后，**仍开着旧页面**的用户手里：
 *   · 旧 index.html（内存里的）指向旧 hash
 *   · 旧 hash 的文件已被新部署删掉（`rsync --delete`）
 *   · 用户点任何一个路由 → 动态 import 旧 chunk → 404 → 白屏
 *
 * 这个条的职责就是**在用户点到死链之前**告诉他"该刷新了"。
 * 没有它，用户看到的是"点了没反应"或白屏，然后来找班长。
 *
 * ## 文案为什么不说"更新应用"
 *
 * iOS PWA 上这是唯一的更新路径，说"更新应用"会让用户去找 App Store
 * （`W-W-11`）。统一说"刷新即可"。
 */

import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { applyUpdate, onUpdateAvailable } from '@/lib/pwa/register';
import type { UpdateInfo } from '@/lib/pwa/register';

/** 横幅高度（`h-9`）。壳层（AppShell）按这个值让位。 */
const BANNER_H = '2.25rem';

/**
 * 横幅是 `fixed` 的，如果不告诉壳层，它会**压在顶栏上面**：
 * 顶栏标题、工作区下拉、侧栏 logo 全部被盖住（截图里 `/leave` 就是三条内容
 * 挤在同一条 36px 里）。所以显示时往 `<html>` 写 `--cp-banner-h`，
 * AppShell 用这个变量给侧栏 / 顶栏 / 内容区做顶部让位；消失时清回 0。
 */
function setBannerHeight(value: string) {
  const root = document.documentElement;
  if (value === '0px') root.style.removeProperty('--cp-banner-h');
  else root.style.setProperty('--cp-banner-h', value);
}

export function UpdatePrompt() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);

  useEffect(() => onUpdateAvailable(setInfo), []);

  useEffect(() => {
    setBannerHeight(info ? BANNER_H : '0px');
    return () => setBannerHeight('0px');
  }, [info]);

  if (!info) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-0 z-50 flex h-9 items-center justify-center gap-2 border-b border-brand/30 bg-brand-soft px-3 text-[12px] font-medium text-brand"
      style={{ top: 'var(--cp-safe-top, 0px)' }}
    >
      <span>有新版本，刷新即可</span>
      <button
        type="button"
        onClick={applyUpdate}
        className="ml-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 underline decoration-current/40 underline-offset-2 hover:bg-brand/10"
      >
        <RefreshCw className="size-3" aria-hidden />
        立即刷新
      </button>
    </div>
  );
}
