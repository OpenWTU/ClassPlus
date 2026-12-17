import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * 状态卡：极简页里「一屏一卡」的那个卡（设计方案 §二 构件 1）。
 *
 * 为什么统一成一个组件：签到有 8 个状态，如果每个状态自己拼一套排版，
 * 切换时会出现位移、字号跳变、按钮位置漂移。统一后**只换配色和图标**，
 * 版式零位移——这是「一屏一卡」的纪律。
 *
 * 配色只走现有 token：图标圆底用实色 + 白图标（不依赖 soft 底的对比度，
 * 暗色模式下同样成立），边框/底色用对应的 soft 变体。
 */

export type StatusCardTone =
  | 'success'
  | 'accent'
  | 'warning'
  | 'danger'
  | 'brand'
  | 'neutral';

const TONES: Record<
  StatusCardTone,
  { border: string; bg: string; solid: string; text: string; divider: string; iconText: string }
> = {
  success: {
    border: 'border-success/40',
    bg: 'bg-success-soft',
    solid: 'bg-success',
    text: 'text-success',
    divider: 'border-success/25',
    iconText: 'text-white',
  },
  accent: {
    border: 'border-accent/40',
    bg: 'bg-accent-soft',
    solid: 'bg-accent',
    text: 'text-accent',
    divider: 'border-accent/25',
    iconText: 'text-white',
  },
  warning: {
    border: 'border-warning/40',
    bg: 'bg-warning-soft',
    solid: 'bg-warning',
    text: 'text-warning',
    divider: 'border-warning/25',
    iconText: 'text-white',
  },
  danger: {
    border: 'border-danger/40',
    bg: 'bg-danger-soft',
    solid: 'bg-danger',
    text: 'text-danger',
    divider: 'border-danger/25',
    iconText: 'text-white',
  },
  brand: {
    border: 'border-brand/40',
    bg: 'bg-brand-soft',
    solid: 'bg-brand',
    text: 'text-brand',
    divider: 'border-brand/25',
    iconText: 'text-brand-fg',
  },
  neutral: {
    border: 'border-border',
    bg: 'bg-surface',
    /*
      原来是 `bg-fg-subtle` —— 一块**实心中灰**圆盘配白图标。
      浅色下像是「已禁用」的按钮，暗色下（fg-subtle 是中灰、卡片是深蓝黑）
      整块发亮，反而成了全屏最抢眼的东西。
      「还没到签到时间」是「等待」，不是「出错」也不是「不可用」，
      所以改成浅底 + 描边 + 灰图标，安静待在那里。
    */
    solid: 'bg-surface-2 ring-1 ring-border',
    text: 'text-fg-muted',
    divider: 'border-border',
    iconText: 'text-fg-muted',
  },
};

export interface StatusCardProps {
  tone: StatusCardTone;
  icon: LucideIcon;
  /** 状态词，例如「已签到」「你在围栏外」 */
  label: string;
  /**
   * 主结果：一般是时间或数字（会按 40px + tabular-nums 渲染）。
   * 传 ReactNode 是为了让「输入框 / 大按钮」这类状态直接占这一位。
   */
  result?: ReactNode;
  /** 主结果是否按大数字排版（输入框/按钮类状态传 false） */
  numeric?: boolean;
  /** 上下文行：活动名 · 方式 · 距离 之类，一行 12px */
  context?: ReactNode;
  /** 动作区：主按钮 + 次链接，放在分隔线下面 */
  actions?: ReactNode;
  /** 紧凑版（班委「我今天要签到的」小卡）：无大底色、图标缩小、左对齐 */
  compact?: boolean;
  className?: string;
}

export function StatusCard({
  tone,
  icon: Icon,
  label,
  result,
  numeric = true,
  context,
  actions,
  compact = false,
  className,
}: StatusCardProps) {
  const t = TONES[tone];

  if (compact) {
    return (
      <div
        className={cn(
          'flex items-center gap-2.5 rounded-[10px] border border-border bg-surface px-3 py-2',
          className,
        )}
      >
        <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full', t.solid)}>
          <Icon className={cn('size-4', t.iconText)} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-fg">
            {label}
            {typeof result === 'string' ? <span className="ml-1 tabular-nums">{result}</span> : null}
          </p>
          {context ? <p className="truncate text-[11px] text-fg-subtle">{context}</p> : null}
        </div>
        {actions}
      </div>
    );
  }

  return (
    <div className={cn('rounded-2xl border-2 p-5 sm:p-6', t.border, t.bg, className)}>
      <div className="flex flex-col items-center text-center">
        {/* 图标圆底是全屏唯一的重色块，形成视觉锚点 */}
        <span className={cn('flex size-16 items-center justify-center rounded-full', t.solid)}>
          <Icon className={cn('size-7', t.iconText)} aria-hidden />
        </span>

        <p className={cn('mt-4 text-[16px] font-semibold', t.text)}>{label}</p>

        {result != null ? (
          numeric ? (
            <p className="text-center text-[40px] font-semibold leading-[48px] tabular-nums tracking-[-0.02em] text-fg">
              {result}
            </p>
          ) : (
            <div className="mt-3 w-full">{result}</div>
          )
        ) : null}

        {context ? (
          <div className="mt-1 max-w-full text-[12px] leading-relaxed text-fg-subtle">{context}</div>
        ) : null}
      </div>

      {actions ? (
        <div className={cn('mt-4 border-t pt-4', t.divider)}>{actions}</div>
      ) : null}
    </div>
  );
}
