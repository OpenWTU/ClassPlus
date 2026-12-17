import { cn } from '@/lib/cn';

export interface AvatarProps {
  name?: string | null;
  src?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
  /** 右下角状态点 */
  status?: 'online' | 'offline' | null;
}

const SIZES = {
  xs: 'size-6 text-[10px]',
  sm: 'size-8 text-[11px]',
  md: 'size-9 text-[12px]',
  lg: 'size-12 text-[15px]',
} as const;

function initials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  // 中文名取后两字，英文名取首字母
  if (/[\u4e00-\u9fa5]/.test(trimmed)) {
    return trimmed.length <= 2 ? trimmed : trimmed.slice(-2);
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  return trimmed.slice(0, 2).toUpperCase();
}

/** 按名字散列出一个稳定的品牌色相，避免每个人都是同一个颜色 */
function hueOf(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 360;
  return 190 + (hash % 60); // 190–250：蓝～靛，落在学院蓝色域内
}

export function Avatar({ name, src, size = 'md', className, status }: AvatarProps) {
  const label = name?.trim() || '未命名';
  const hue = hueOf(label);
  return (
    <span className={cn('relative inline-flex shrink-0', className)}>
      {src ? (
        <img
          src={src}
          alt={label}
          className={cn('rounded-full object-cover ring-1 ring-border', SIZES[size])}
        />
      ) : (
        <span
          className={cn(
            'inline-flex items-center justify-center rounded-full font-semibold text-white ring-1 ring-black/5 select-none',
            SIZES[size],
          )}
          style={{ backgroundColor: `hsl(${hue} 62% 45%)` }}
          aria-label={label}
          role="img"
        >
          {initials(label)}
        </span>
      )}
      {status ? (
        <span
          className={cn(
            'absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-surface',
            status === 'online' ? 'bg-success' : 'bg-fg-subtle',
          )}
          aria-hidden
        />
      ) : null}
    </span>
  );
}
