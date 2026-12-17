import { ChevronRight, HardDrive } from 'lucide-react';
import { cn } from '@/lib/cn';
import { SPACE_LABEL, splitPath, type FileSpace } from './types';

export interface FileBreadcrumbProps {
  space: FileSpace;
  path: string;
  onNavigate: (path: string) => void;
  className?: string;
}

/**
 * 面包屑路径导航：空间名 → 逐级目录。
 * 每一段都 ≥44px 的点击热区（padding），移动端可横向滚动。
 */
export function FileBreadcrumb({ space, path, onNavigate, className }: FileBreadcrumbProps) {
  const segments = splitPath(path);
  const crumbs = segments.map((name, index) => ({
    name,
    /** 点第 index 段 → 保留前 index+1 段 */
    path: segments.slice(0, index + 1).join('/'),
  }));

  return (
    <nav
      aria-label="文件路径"
      className={cn(
        'flex items-center gap-0.5 overflow-x-auto whitespace-nowrap rounded-card border border-border bg-surface px-2 py-1',
        className,
      )}
    >
      <button
        type="button"
        onClick={() => onNavigate('')}
        className={cn(
          'flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-[8px] px-2 py-1.5 text-[13px] transition-colors',
          segments.length === 0 ? 'font-medium text-fg' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
        )}
      >
        <HardDrive className="size-3.5 shrink-0" aria-hidden />
        {SPACE_LABEL[space]}
      </button>

      {crumbs.map((crumb, index) => {
        const last = index === crumbs.length - 1;
        return (
          <span key={crumb.path} className="flex shrink-0 items-center">
            <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
            <button
              type="button"
              onClick={() => onNavigate(crumb.path)}
              disabled={last}
              className={cn(
                'max-w-[10rem] truncate rounded-[8px] px-2 py-1.5 text-[13px] transition-colors',
                last
                  ? 'font-medium text-fg'
                  : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
              )}
              aria-current={last ? 'page' : undefined}
            >
              {crumb.name}
            </button>
          </span>
        );
      })}

      {segments.length > 0 ? (
        <button
          type="button"
          onClick={() => onNavigate(segments.slice(0, -1).join('/'))}
          className="ml-auto shrink-0 rounded-[8px] px-2 py-1.5 text-[12px] text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
        >
          上一级
        </button>
      ) : null}
    </nav>
  );
}
