import { Link } from '@tanstack/react-router';
import { LogOut, Moon, Sun, X } from 'lucide-react';
import { NoticeUnreadBadge } from '@/features/notice/NoticeUnreadBadge';
import { cn } from '@/lib/cn';
import { isActivePath, NAV_GROUP_LABELS, type NavItem } from './nav-config';

interface MobileMoreSheetProps {
  open: boolean;
  onClose: () => void;
  pathname: string;
  items: NavItem[];
  resolvedTheme: 'light' | 'dark';
  onToggleTheme: () => void;
  onLogout: () => void;
}

const GROUP_ORDER: NavItem['group'][] = ['daily', 'class', 'manage'];

/**
 * 移动端「更多」全功能抽屉（<768px）。
 * 解决底部 Tab 空间有限导致的深层入口断链问题：所有页面均可在任意位置两步直达。
 */
export function MobileMoreSheet({
  open,
  onClose,
  pathname,
  items,
  resolvedTheme,
  onToggleTheme,
  onLogout,
}: MobileMoreSheetProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end bg-[var(--cp-scrim)] backdrop-blur-[2px] md:hidden"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="全部功能导航"
    >
      <div
        className="max-h-[82vh] w-full overflow-y-auto rounded-t-2xl border-t border-border bg-surface px-4 pt-3 pb-[calc(var(--cp-safe-bottom)+1.25rem)] shadow-[var(--cp-shadow-pop)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-border-strong" aria-hidden />

        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-[15px] font-semibold text-fg">全部功能</h2>
            <p className="text-[11px] text-fg-subtle">按使用场景归类，点击直达</p>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleTheme}
              className="flex size-9 items-center justify-center rounded-xl border border-border bg-surface-2 text-fg-muted active:scale-95"
              aria-label="切换深浅色"
            >
              {resolvedTheme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex size-9 items-center justify-center rounded-xl bg-surface-2 text-fg-muted active:scale-95"
              aria-label="关闭菜单"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="space-y-4">
          {GROUP_ORDER.map((group) => {
            const groupItems = items.filter((it) => it.group === group);
            if (groupItems.length === 0) return null;
            return (
              <section key={group}>
                <p className="mb-2 text-[11px] font-medium tracking-wide text-fg-subtle">
                  {NAV_GROUP_LABELS[group]}
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {groupItems.map((item) => {
                    const Icon = item.icon;
                    const active = isActivePath(pathname, item.to);
                    return (
                      <Link
                        key={item.to}
                        to={item.to}
                        onClick={onClose}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                          'relative flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-center transition-colors active:scale-[0.98]',
                          active
                            ? 'border-brand/40 bg-brand-soft text-brand'
                            : 'border-border bg-surface-2/40 text-fg hover:bg-surface-hover',
                        )}
                      >
                        <Icon className="size-5 shrink-0" aria-hidden />
                        <span className="truncate text-[12px] font-medium">{item.label}</span>
                        {item.to === '/notices' ? (
                          <span className="absolute right-1.5 top-1.5">
                            <NoticeUnreadBadge />
                          </span>
                        ) : null}
                      </Link>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>

        <div className="mt-4 border-t border-border pt-3">
          <button
            type="button"
            onClick={() => {
              onClose();
              onLogout();
            }}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-border bg-surface-2/60 text-[13px] font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <LogOut className="size-4" aria-hidden />
            退出当前账号
          </button>
        </div>
      </div>
    </div>
  );
}
