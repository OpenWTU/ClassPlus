/**
 * 大屏的「无数据态」整屏兜底：加载中 / 无权限 / 签到未开启 / 接口挂了。
 *
 * 单独抽出来是为了满足一条硬要求：**任何失败都不能白屏**。
 * 投影前的老师看不到开发者工具，所以这里每一种失败都给一张能读的深色卡片 +
 * 一句「该怎么做」+ 一个可点的按钮。
 */

import { CircleAlert, Loader2, ShieldX } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type ScreenFallbackTone = 'loading' | 'error' | 'forbidden';

export interface ScreenFallbackProps {
  tone: ScreenFallbackTone;
  title: string;
  message: string;
  /** 补充说明（接口原始 message 等），小字灰色 */
  detail?: string | null;
  actions?: ReactNode;
  className?: string;
}

export function ScreenFallback({ tone, title, message, detail, actions, className }: ScreenFallbackProps) {
  const Icon = tone === 'loading' ? Loader2 : tone === 'forbidden' ? ShieldX : CircleAlert;
  const iconColor = tone === 'loading' ? 'text-sky-400' : tone === 'forbidden' ? 'text-amber-400' : 'text-rose-400';

  return (
    <div
      className={cn(
        'flex h-dvh min-h-dvh w-full flex-col items-center justify-center px-6 text-center',
        className,
      )}
      style={{
        backgroundColor: '#0B1220',
        backgroundImage:
          'radial-gradient(circle at 50% 0%, rgba(56,189,248,0.10), transparent 60%)',
      }}
    >
      <Icon className={cn('size-9', iconColor, tone === 'loading' && 'animate-spin')} aria-hidden />
      <h1 className="mt-4 text-[clamp(20px,2.2vw,30px)] font-semibold text-white">{title}</h1>
      <p className="mt-2 max-w-[46ch] text-[clamp(13px,1.1vw,16px)] leading-relaxed text-white/60">
        {message}
      </p>
      {detail ? (
        <p className="mt-2 max-w-[52ch] break-words rounded-[10px] bg-white/[0.05] px-3 py-1.5 font-mono text-[11px] text-white/40">
          {detail}
        </p>
      ) : null}
      {actions ? <div className="mt-6 flex flex-wrap items-center justify-center gap-3">{actions}</div> : null}
    </div>
  );
}

/** 大屏上的按钮样式（不吃 light/dark token，固定深色投影配色） */
export function screenButtonClass(variant: 'solid' | 'ghost' = 'ghost'): string {
  return cn(
    'inline-flex h-10 select-none items-center justify-center gap-2 rounded-[10px] px-4 text-[14px] font-medium',
    'transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/50',
    variant === 'solid'
      ? 'bg-sky-500 text-[#06121f] hover:bg-sky-400'
      : 'border border-white/15 bg-white/[0.06] text-white/80 hover:bg-white/[0.12] hover:text-white',
  );
}
