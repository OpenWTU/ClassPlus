/**
 * iOS 安装引导条 —— **只在"能装但还没装"的那一种宿主上出现**。
 *
 * ## 为什么这条必须存在
 *
 * iOS 16.4+ 的 Web Push **只在"添加到主屏幕"之后的独立 App 里可用**。
 * 在 Safari 标签页里 `window.PushManager` 是 `undefined` ——
 * 不是权限被拒，是根本没有这个 API。
 *
 * 结果是：同学打开网页，进设置点「开启系统通知」，开关永远是灰的，
 * 他会以为功能坏了。所以必须在**他还没走到那一步之前**就告诉他先装到主屏。
 *
 * ## 为什么是文档流里的卡片而不是固定底栏
 *
 * 固定底栏要跟底部导航（`--cp-bottombar-h`）+ 安全区抢位置，
 * 每加一个 fixed 元素就要在内容区补一次 padding，很容易在某个机型上压住按钮。
 * 这条提示只在首次可见、点一下就不再出现，放在内容顶部足够，且不会遮挡任何东西。
 *
 * ## 什么时候不显示
 *
 * | 宿主 | 显示 | 理由 |
 * |---|---|---|
 * | `ios_safari` 且未安装 | ✅ | 唯一真的需要引导的情况 |
 * | `ios_pwa`（已安装） | ❌ | 已经装好了，再提示就是骚扰 |
 * | Android / 桌面 / 壳内 | ❌ | 它们有自己的安装方式（APK / 浏览器），文案不对 |
 * | 用户点过「知道了」 | ❌（14 天内） | 反复弹会让人烦，但也不该永久消失（换了新手机还会需要） |
 */

import { useState } from 'react';
import { Share, Smartphone, X } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { host } from '@/lib/capability/host';

/** 点「知道了」之后冷静多久 */
const DISMISS_DAYS = 14;
const KEY = 'cp_ios_install_dismissed_at';

function shouldShow(): boolean {
  const info = host();
  if (info.kind !== 'ios_safari') return false;
  if (info.standalone) return false;
  try {
    const at = Number(window.localStorage.getItem(KEY) ?? '0');
    if (!at) return true;
    return Date.now() - at > DISMISS_DAYS * 24 * 3600_000;
  } catch {
    /* 隐私模式下 localStorage 会抛；那就每次都显示，不算致命 */
    return true;
  }
}

export function IosInstallBanner() {
  const [visible, setVisible] = useState<boolean>(() => shouldShow());

  if (!visible) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(KEY, String(Date.now()));
    } catch {
      /* 存不了就算了，本次会话内隐藏 */
    }
    setVisible(false);
  };

  return (
    <Card padding="sm" className="mb-3 border-brand/30 bg-brand-soft/40">
      <div className="flex items-start gap-2.5">
        <Smartphone className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold text-fg">装到主屏才能收到通知</p>
          <p className="mt-1 text-[12px] leading-relaxed text-fg-muted">
            这是 iPhone 的限制：只有「添加到主屏幕」之后的独立窗口才有推送能力。
          </p>
          <ol className="mt-2 space-y-1 text-[12px] leading-relaxed text-fg-muted">
            <li className="flex items-center gap-1.5">
              <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-brand/15 text-[10px] font-semibold text-brand">
                1
              </span>
              点底部中间的
              <Share className="size-3.5 text-brand" aria-hidden />
              分享按钮
            </li>
            <li className="flex items-center gap-1.5">
              <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-brand/15 text-[10px] font-semibold text-brand">
                2
              </span>
              往上滑，选「添加到主屏幕」→ 右上角「添加」
            </li>
          </ol>
          <p className="mt-2 text-[11px] text-fg-subtle">
            装好后从主屏图标打开，在「我的 → 设置 → 系统通知」里开启即可。
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="-m-1 shrink-0 rounded-[8px] p-1.5 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
          aria-label="知道了，不再提示"
        >
          <X className="size-4" />
        </button>
      </div>
    </Card>
  );
}
