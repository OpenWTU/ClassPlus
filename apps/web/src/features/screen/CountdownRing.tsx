/**
 * 倒计时环 —— 显示当前二维码还剩几秒失效。
 *
 * 纯 SVG，`stroke-dashoffset` 过渡，不依赖任何动画库；
 * 剩余 ≤ 5s 变琥珀色提醒「马上换码」，暂停（页面不可见）时整体置灰。
 */

import { cn } from '@/lib/cn';
import { formatSeconds } from './format';

export interface CountdownRingProps {
  remainingMs: number;
  windowMs: number;
  /** 轮询已暂停（页面不可见）：置灰并显示暂停文案 */
  paused: boolean;
  size?: number;
  className?: string;
}

const RADIUS = 37;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function CountdownRing({ remainingMs, windowMs, paused, size = 92, className }: CountdownRingProps) {
  const safeWindow = windowMs > 0 ? windowMs : 30_000;
  const ratio = Math.max(0, Math.min(1, remainingMs / safeWindow));
  const urgent = !paused && remainingMs <= 5000;

  const stroke = paused ? 'rgba(255,255,255,0.28)' : urgent ? '#FBBF24' : '#38BDF8';

  return (
    <div className={cn('relative shrink-0', className)} style={{ width: size, height: size }}>
      <svg viewBox="0 0 88 88" width={size} height={size} className="-rotate-90">
        <circle cx="44" cy="44" r={RADIUS} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth={7} />
        <circle
          cx="44"
          cy="44"
          r={RADIUS}
          fill="none"
          stroke={stroke}
          strokeWidth={7}
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - ratio)}
          style={{ transition: 'stroke-dashoffset 240ms linear, stroke 300ms linear' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span
          className={cn(
            'font-semibold tabular-nums',
            paused ? 'text-white/45' : urgent ? 'text-amber-300' : 'text-white',
          )}
          style={{ fontSize: size * 0.3 }}
        >
          {formatSeconds(remainingMs)}
        </span>
        <span className="mt-1 text-[10px] tracking-[0.16em] text-white/40">SEC</span>
      </div>
    </div>
  );
}
