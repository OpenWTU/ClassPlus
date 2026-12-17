import { cn } from '@/lib/cn';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

/**
 * 分段控件（设计方案 构件 5）。
 *
 * 没有复用 `@/components/ui/tabs` 的 pill 变体：它的按钮是 py-1.5（约 34px），
 * 达不到 44px 的触控目标，而这里是整页唯一的视图开关，点不中就是错屏。
 *
 * v2 改的是「手感」：高亮不再是静态色块，而是一枚**滑块**——
 * 切段时滑块平移过去（200ms），人有物理感，也知道自己刚切了哪边。
 * 滑块用 `bg-surface + shadow-card`，与卡体系一致；暗色下靠 shadow 与底色差成立。
 */
export function Segmented<T extends string>({ options, value, onChange, className }: SegmentedProps<T>) {
  const activeIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const count = options.length || 1;
  const widthPct = 100 / count;

  return (
    <div
      role="tablist"
      className={cn(
        'relative flex h-11 items-center rounded-[14px] bg-surface-2 p-1',
        className,
      )}
    >
      {/* 滑块：绝对定位 + 平移，宽度按段数均分 */}
      <span
        aria-hidden
        className="absolute inset-y-1 left-1 rounded-[10px] bg-surface shadow-card transition-transform duration-200 ease-out"
        style={{
          width: `calc(${widthPct}% - 4px)`,
          transform: `translateX(calc(${activeIndex} * (100% + 4px)))`,
        }}
      />
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'relative z-10 inline-flex h-9 flex-1 items-center justify-center rounded-[10px] px-3',
              'text-[13px] font-medium transition-colors duration-150',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
              active ? 'text-fg' : 'text-fg-muted hover:text-fg',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
