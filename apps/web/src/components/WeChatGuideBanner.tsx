import { useState } from 'react';
import { Copy, Check, ExternalLink, Compass, X } from 'lucide-react';
import { caps } from '@/lib/capability';

export interface WeChatGuideBannerProps {
  /** 业务场景文案，如「扫码签到与定位」或「附件下载」 */
  scene: string;
  className?: string;
}

/**
 * 微信内置浏览器引导条（严格遵循能力门面铁律：仅通过 `caps.hostKind === 'wechat'` 判断）。
 *
 * 提供两个一键逃生动作：
 * 1. 复制当前链接，引导在右上角菜单选「在默认浏览器打开」
 * 2. 尝试通过 `classplus://open?path=...` 唤起 ClassPlus Android 壳
 */
export function WeChatGuideBanner({ scene, className = '' }: WeChatGuideBannerProps) {
  const [dismissed, setDismissed] = useState(false);
  const [copied, setCopied] = useState(false);

  if (caps.hostKind !== 'wechat' || dismissed) return null;

  const currentUrl = typeof window !== 'undefined' ? window.location.href : '';
  const currentPath =
    typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/';
  const appDeepLink = `classplus://open?path=${encodeURIComponent(currentPath)}`;

  async function handleCopy() {
    if (!currentUrl) return;
    try {
      await navigator.clipboard.writeText(currentUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* 降级忽略 */
    }
  }

  return (
    <div
      role="status"
      className={`rounded-xl border border-amber-300/70 bg-amber-50/90 px-4 py-3 text-sm text-amber-950 shadow-xs dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-100 ${className}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <Compass className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0 space-y-1">
            <p className="font-medium leading-snug">
              当前在微信内置浏览器中打开，{scene}可能受限
            </p>
            <p className="text-xs text-amber-800/90 dark:text-amber-200/80">
              建议点击右上角「···」选择「在默认浏览器打开」，或直接唤起 ClassPlus App 获得完整体验。
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1.5">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/70 bg-white/90 px-2.5 py-1 text-xs font-medium text-amber-950 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-900/50 dark:text-amber-100"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? '已复制链接' : '复制当前链接'}
              </button>
              <a
                href={appDeepLink}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-amber-950"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                在 ClassPlus App 打开
              </a>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="关闭提示"
          className="rounded-md p-1 text-amber-700/80 hover:bg-amber-200/60 dark:text-amber-300 dark:hover:bg-amber-900/60"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
