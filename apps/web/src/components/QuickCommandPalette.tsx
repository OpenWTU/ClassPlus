import { useNavigate } from '@tanstack/react-router';
import { CornerDownLeft, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { NAV_GROUP_LABELS, type NavItem } from './nav-config';

interface QuickCommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: NavItem[];
}

/**
 * 全局快捷跳转面板（⌘K / Ctrl+K 或顶栏搜索按钮唤起）。
 * 支持中文名称、功能描述与拼音/别名关键词实时过滤，键盘上下选择回车直达。
 */
export function QuickCommandPalette({ open, onOpenChange, items }: QuickCommandPaletteProps) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const haystack = [item.label, item.desc, item.to, ...(item.keywords ?? [])]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, query]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      } else if (open && e.key === 'Escape') {
        e.preventDefault();
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  if (!open) return null;

  const go = (to: string) => {
    onOpenChange(false);
    void navigate({ to });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--cp-scrim)] px-3 pt-[12vh] backdrop-blur-[2px]"
      onClick={() => onOpenChange(false)}
      role="dialog"
      aria-modal="true"
      aria-label="快捷跳转"
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-border bg-surface shadow-[var(--cp-shadow-pop)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-border px-3.5 py-2.5">
          <Search className="size-4 shrink-0 text-fg-subtle" aria-hidden />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
              } else if (e.key === 'Enter' && filtered[activeIndex]) {
                e.preventDefault();
                go(filtered[activeIndex].to);
              }
            }}
            placeholder="搜索功能或页面（如：签到、请假、课表、文件、改密码）…"
            className="h-8 w-full bg-transparent text-[14px] text-fg placeholder:text-fg-subtle focus:outline-none"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="rounded-md p-1 text-fg-subtle hover:bg-surface-hover hover:text-fg"
              aria-label="清空搜索"
            >
              <X className="size-4" />
            </button>
          ) : null}
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <p className="px-3 py-8 text-center text-[13px] text-fg-muted">没有找到匹配的功能</p>
          ) : (
            <ul className="space-y-0.5">
              {filtered.map((item, idx) => {
                const Icon = item.icon;
                const active = idx === activeIndex;
                return (
                  <li key={item.to}>
                    <button
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => go(item.to)}
                      className={cn(
                        'flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors',
                        active ? 'bg-brand-soft text-brand' : 'text-fg hover:bg-surface-hover',
                      )}
                    >
                      <span
                        className={cn(
                          'flex size-8 shrink-0 items-center justify-center rounded-lg',
                          active ? 'bg-brand text-brand-fg' : 'bg-surface-2 text-fg-muted',
                        )}
                      >
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{item.label}</span>
                        <span className="block truncate text-[11px] text-fg-subtle">{item.desc}</span>
                      </span>
                      <span className="hidden shrink-0 text-[10px] text-fg-subtle sm:inline">
                        {NAV_GROUP_LABELS[item.group]}
                      </span>
                      {active ? <CornerDownLeft className="size-3.5 shrink-0 opacity-70" aria-hidden /> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="hidden items-center justify-between border-t border-border bg-surface-2/60 px-3.5 py-2 text-[11px] text-fg-subtle sm:flex">
          <span>↑↓ 切换 · Enter 跳转 · Esc 关闭</span>
          <span>⌘K / Ctrl+K 随时唤起</span>
        </div>
      </div>
    </div>
  );
}
