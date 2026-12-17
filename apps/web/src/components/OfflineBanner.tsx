/**
 * 离线提示条（`W-O-04` / `W-O-05`）。
 *
 * ## 为什么是 fixed 覆盖而不是挤压内容
 *
 * 挤压内容会让整页抖动 —— 用户正在点签到按钮，提示条一出现把按钮推下去 32px，
 * 点空了。所以固定覆盖 + 给 `body` 加 `padding-top` 补偿（只加一次，
 * 提示条出现/消失时不动 padding）。
 *
 * 实际做法更简单：提示条贴在**顶部安全区下方**，并且只在离线时渲染。
 * 内容区的 `padding-top` 由 `--cp-safe-top` 统一处理，不因为提示条变化
 * —— 32px 的遮挡在视觉上可接受，换来的是不抖。
 */

import { useEffect, useState } from 'react';
import { RotateCw, WifiOff } from 'lucide-react';
import { isOffline, onOnlineChange } from '@/lib/net/status';
import { cn } from '@/lib/cn';

export interface OfflineBannerProps {
  /** 提示条高度占用（px）。父级如果自己处理顶部间距，可传 0 */
  className?: string;
}

export function OfflineBanner({ className }: OfflineBannerProps) {
  const [offline, setOffline] = useState(isOffline());

  useEffect(() => onOnlineChange(setOffline), []);

  if (!offline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        // `bg-warning-soft` + `text-warning` 是现有主题里唯一在浅色/暗色下
        // 对比度都够的一对（`bg-warning` 在暗色模式下是亮橙色，白字看不清）
        'fixed inset-x-0 z-50 flex h-8 items-center justify-center gap-2 border-b border-warning/30 bg-warning-soft px-3 text-[12px] font-medium text-warning',
        className,
      )}
      /**
       * 顶部位置：贴安全区下方。壳内 `env()` 恒为 0，所以统一用
       * `--cp-safe-top`（由能力层写入，浏览器里是 env() 的真实值）。
       */
      style={{ top: 'var(--cp-safe-top, 0px)' }}
    >
      <WifiOff className="size-3.5 shrink-0" aria-hidden />
      <span>当前没有网络，操作可能失败</span>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="ml-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 underline decoration-current/40 underline-offset-2 hover:bg-warning/10"
      >
        <RotateCw className="size-3" aria-hidden />
        重试
      </button>
    </div>
  );
}
