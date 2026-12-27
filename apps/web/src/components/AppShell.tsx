import { IosInstallBanner } from '@/components/IosInstallBanner';
import { Link, Navigate, Outlet, useRouterState } from '@tanstack/react-router';
import {
  Bell,
  Building2,
  CalendarCheck,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Moon,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRealtimeBridge } from '@/lib/useRealtimeBridge';
import { useAuth } from '@/lib/auth';
import { NoticeUnreadBadge } from '@/features/notice/NoticeUnreadBadge';
import { primeScanFromPath } from '@/features/checkin/scanLanding';
import { cn } from '@/lib/cn';
import { useTheme } from '@/lib/theme';
import { Dropdown, DropdownDivider, DropdownItem, DropdownLabel } from './Dropdown';
import { MobileMoreSheet } from './MobileMoreSheet';
import {
  ALL_NAV_ITEMS,
  NAV_GROUP_LABELS,
  filterNavByRole,
  isActivePath,
  type NavItem,
} from './nav-config';
import { QuickCommandPalette } from './QuickCommandPalette';
import { Avatar } from './ui/avatar';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Skeleton } from './ui/skeleton';
import { Tooltip } from './ui/tooltip';

const SIDEBAR_KEY = 'cp_sidebar_collapsed';

export type { NavItem };

/** 向后兼容导出：全量主导航项 */
export const NAV_ITEMS: NavItem[] = ALL_NAV_ITEMS;

/**
 * 移动端底部核心 4 项 + 第 5 项「更多」全功能抽屉（<768px）。
 * 相比原 6 格拥挤底栏（60px/格且无法直达通知/课表/文件/管理页），
 * 5 格布局每格 ≥72px，符合人体工学触控面积，且任意页面 ≤2 步可达全部功能。
 */
export const TAB_ITEMS: Pick<NavItem, 'to' | 'label' | 'icon'>[] = [
  { to: '/', label: '首页', icon: LayoutDashboard },
  { to: '/checkin', label: '签到', icon: CalendarCheck },
  { to: '/notices', label: '通知', icon: Bell },
  { to: '/timetable', label: '课表', icon: CalendarDays },
];

const GROUP_ORDER: NavItem['group'][] = ['daily', 'class', 'manage'];

const ROLE_LABEL: Record<string, string> = {
  class_admin: '班长',
  class_officer: '班委',
  student: '同学',
  guest: '访客',
  platform_admin: '平台管理员',
  cross_class_admin: '跨班管理员',
};

function roleLabel(role: string | undefined): string {
  if (!role) return '';
  return ROLE_LABEL[role] ?? role;
}

const EXTRA_TITLES: Record<string, string> = {
  '/leave': '请假',
  '/overview': '班务总览',
  '/audit': '审计日志',
  '/scan-students': '扫学生码',
  '/screen': '投屏',
  '/checkin': '签到',
};

function routeLabel(pathname: string): string {
  const nav = ALL_NAV_ITEMS.find((item) => isActivePath(pathname, item.to));
  if (nav) return nav.label;
  const head = `/${pathname.split('/')[1] ?? ''}`;
  return EXTRA_TITLES[head] ?? 'ClassPlus';
}

function readCollapsed(): boolean {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_KEY);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch {
    /* ignore */
  }
  return typeof window !== 'undefined' ? window.innerWidth < 1280 : false;
}

function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cn('flex items-center gap-2', compact && 'justify-center')}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-brand text-brand-fg shadow-xs">
        <GraduationCap className="size-4.5" aria-hidden />
      </span>
      {!compact ? (
        <span className="min-w-0">
          <span className="block text-[15px] font-semibold leading-tight tracking-[-0.01em] text-fg">
            ClassPlus
          </span>
          <span className="block text-[11px] leading-tight text-fg-subtle">班级站群</span>
        </span>
      ) : null}
    </div>
  );
}

/**
 * 多端自适应应用外壳：
 * - Desktop (≥1280px)：分组展开侧栏 + 顶栏快捷搜索 + 主内容区
 * - Tablet (768px–1279px)：自动收起图标侧栏（支持 Tooltip 与手动展开）
 * - Mobile (<768px)：紧凑顶栏 + 5 格人体工学底栏 + 「更多」全功能底部抽屉
 */
export function AppShell() {
  const {
    status,
    user,
    workspaces,
    currentWorkspace,
    setWorkspace,
    platform,
    logout,
    sessionError,
    refreshMe,
  } = useAuth();
  const { resolved, toggle } = useTheme();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [collapsed, setCollapsed] = useState<boolean>(() => readCollapsed());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [collapsed]);

  useRealtimeBridge(status === 'authenticated');

  const visibleNavItems = useMemo(
    () =>
      filterNavByRole(ALL_NAV_ITEMS, {
        canOfficer: currentWorkspace?.canOfficer,
        canManage: currentWorkspace?.canManage,
      }),
    [currentWorkspace?.canOfficer, currentWorkspace?.canManage],
  );

  const handleLogout = useCallback(() => {
    void logout();
  }, [logout]);

  if (status === 'loading') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-bg">
        <BrandMark />
        {sessionError ? (
          <div className="flex max-w-xs flex-col items-center gap-2 px-6 text-center">
            <p className="text-[13px] text-fg-muted">暂时无法确认登录状态</p>
            <p className="text-[12px] leading-relaxed text-fg-subtle">
              登录凭证仍保存在本机，请检查网络后重试。
            </p>
            <Button variant="outline" size="sm" onClick={() => void refreshMe()}>
              重试
            </Button>
          </div>
        ) : (
          <>
            <Skeleton className="h-1.5 w-28" />
            <p className="text-[12px] text-fg-subtle">正在加载会话…</p>
          </>
        )}
      </div>
    );
  }

  if (status === 'anonymous' || !user) {
    /**
     * 扫码签到地址（`/checkin?a=..&t=..`）被拦到登录页时必须整段保留：
     *  - 先记住落地地址并立刻把 30 秒大屏码换成登录缓冲票据；
     *  - 再把完整 pathname+search 放进 `redirect`，登录成功后原样回来自动提交。
     */
    const target =
      typeof window !== 'undefined'
        ? `${window.location.pathname}${window.location.search}${window.location.hash}`
        : '/';
    if (typeof window !== 'undefined') primeScanFromPath(target);
    return <Navigate to="/login" search={{ redirect: target }} replace />;
  }

  const activeLabel = routeLabel(pathname);
  const isMoreRouteActive = !TAB_ITEMS.some((t) => isActivePath(pathname, t.to));

  return (
    <div className="min-h-screen bg-bg">
      {/* ---------------- 侧栏（≥768px，分组展示全部有权入口） ---------------- */}
      <aside
        className={cn(
          'fixed bottom-0 left-0 z-40 hidden flex-col border-r border-border bg-surface transition-[width] duration-200 md:flex',
          'top-[var(--cp-banner-h)]',
          collapsed ? 'w-[var(--cp-sidebar-w-collapsed)]' : 'w-[var(--cp-sidebar-w)]',
        )}
      >
        <div
          className={cn(
            'flex h-[calc(var(--cp-topbar-h)+var(--cp-safe-top))] shrink-0 items-center border-b border-border pt-[var(--cp-safe-top)]',
            collapsed ? 'justify-center px-2' : 'justify-between px-3',
          )}
        >
          <BrandMark compact={collapsed} />
          {!collapsed ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="收起侧栏"
              onClick={() => setCollapsed(true)}
            >
              <ChevronLeft className="size-4" />
            </Button>
          ) : null}
        </div>

        <nav className="flex-1 space-y-3 overflow-y-auto px-2 py-3" aria-label="主导航">
          {GROUP_ORDER.map((group) => {
            const groupItems = visibleNavItems.filter((it) => it.group === group);
            if (groupItems.length === 0) return null;
            return (
              <div key={group} className="space-y-0.5">
                {!collapsed ? (
                  <p className="px-2.5 pb-1 text-[10px] font-semibold tracking-wider text-fg-subtle uppercase">
                    {NAV_GROUP_LABELS[group]}
                  </p>
                ) : (
                  <div className="mx-2 my-1 h-px bg-border/60 first:hidden" aria-hidden />
                )}
                {groupItems.map((item) => {
                  const active = isActivePath(pathname, item.to);
                  const Icon = item.icon;
                  const link = (
                    <Link
                      key={item.to}
                      to={item.to}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'relative flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13px] font-medium transition-colors',
                        collapsed && 'justify-center px-0',
                        active
                          ? 'bg-brand-soft text-brand'
                          : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                      )}
                    >
                      <Icon className="size-4.5 shrink-0" aria-hidden />
                      {!collapsed ? (
                        <span className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span className="truncate">{item.label}</span>
                          {item.to === '/notices' ? <NoticeUnreadBadge /> : null}
                        </span>
                      ) : null}
                    </Link>
                  );
                  return collapsed ? (
                    <Tooltip key={item.to} content={item.label} side="right" className="block w-full">
                      {link}
                    </Tooltip>
                  ) : (
                    link
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className={cn('shrink-0 border-t border-border p-2', collapsed && 'px-1')}>
          {collapsed ? (
            <Button
              variant="ghost"
              size="icon-sm"
              className="mx-auto"
              aria-label="展开侧栏"
              onClick={() => setCollapsed(false)}
            >
              <ChevronRight className="size-4" />
            </Button>
          ) : (
            <div className="flex items-center gap-2 rounded-[10px] px-1.5 py-1.5">
              <Avatar name={user.name} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-fg">{user.name}</p>
                <p className="truncate text-[11px] text-fg-subtle">{user.sno}</p>
              </div>
              <Tooltip content="退出登录" side="top">
                <button
                  type="button"
                  onClick={handleLogout}
                  className="rounded-[8px] p-1.5 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
                  aria-label="退出登录"
                >
                  <LogOut className="size-4" />
                </button>
              </Tooltip>
            </div>
          )}
        </div>
      </aside>

      {/* ---------------- 主区域 ---------------- */}
      <div
        className={cn(
          'min-h-screen transition-[padding] duration-200',
          'pb-[calc(var(--cp-bottombar-h)+var(--cp-safe-bottom)+1rem)] md:pb-0',
          'pt-[var(--cp-banner-h)]',
          collapsed ? 'md:pl-[var(--cp-sidebar-w-collapsed)]' : 'md:pl-[var(--cp-sidebar-w)]',
        )}
      >
        <header
          className={cn(
            'sticky z-30 flex items-center gap-2 border-b border-border bg-surface/85 px-3 backdrop-blur-md sm:px-4',
            'top-[var(--cp-banner-h)]',
            'h-[calc(var(--cp-topbar-h)+var(--cp-safe-top))]',
            'pt-[var(--cp-safe-top)]',
          )}
        >
          <div className="flex min-w-0 items-center gap-2 md:hidden">
            <BrandMark compact />
            <span className="truncate text-[14px] font-semibold text-fg">{activeLabel}</span>
          </div>
          <h2 className="hidden min-w-0 truncate text-[14px] font-semibold text-fg md:block">{activeLabel}</h2>

          <div className="ml-auto flex items-center gap-1.5">
            {/* 全局快捷搜索入口（⌘K） */}
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex h-8 items-center gap-1.5 rounded-[10px] border border-border bg-surface-2/60 px-2 text-[12px] text-fg-subtle transition-colors hover:border-border-strong hover:text-fg sm:px-2.5"
              aria-label="快捷搜索功能"
            >
              <Search className="size-3.5 shrink-0" aria-hidden />
              <span className="hidden sm:inline">快捷跳转…</span>
              <kbd className="hidden rounded border border-border bg-surface px-1 font-mono text-[10px] text-fg-subtle lg:inline">
                ⌘K
              </kbd>
            </button>

            {/* 工作区切换 */}
            {workspaces.length > 0 ? (
              <Dropdown
                widthClass="w-64"
                trigger={({ toggle: t }) => (
                  <button
                    type="button"
                    onClick={t}
                    className="flex h-8 max-w-[9.5rem] items-center gap-1.5 rounded-[10px] border border-border bg-surface px-2 text-left transition-colors hover:border-border-strong sm:max-w-[12rem]"
                    aria-label="切换工作区"
                  >
                    <Building2 className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-fg">
                      {currentWorkspace?.name ?? '未选择班级'}
                    </span>
                    <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                  </button>
                )}
              >
                {({ close }) => (
                  <>
                    <DropdownLabel>我的工作区</DropdownLabel>
                    <div className="max-h-64 overflow-y-auto">
                      {workspaces.map((ws) => (
                        <DropdownItem
                          key={ws.slug}
                          active={ws.slug === currentWorkspace?.slug}
                          onClick={() => {
                            setWorkspace(ws.slug);
                            close();
                          }}
                          trailing={
                            <Badge tone={ws.canManage ? 'brand' : 'neutral'}>{roleLabel(ws.role)}</Badge>
                          }
                        >
                          {ws.name}
                        </DropdownItem>
                      ))}
                    </div>
                    {platform ? (
                      <>
                        <DropdownDivider />
                        <div className="px-2 py-1 text-[11px] text-fg-subtle">平台管理员：可跨班查看</div>
                      </>
                    ) : null}
                  </>
                )}
              </Dropdown>
            ) : null}

            {/* 主题切换 */}
            <Tooltip content={resolved === 'dark' ? '切换到浅色' : '切换到暗色'} side="bottom">
              <button
                type="button"
                onClick={toggle}
                className="hidden rounded-[10px] p-2 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg sm:inline-flex"
                aria-label="切换深浅色"
              >
                {resolved === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </button>
            </Tooltip>

            {/* 用户菜单 */}
            <Dropdown
              widthClass="w-56"
              trigger={({ toggle: t }) => (
                <button
                  type="button"
                  onClick={t}
                  className="flex items-center gap-1.5 rounded-full p-0.5 transition-colors hover:bg-surface-hover"
                  aria-label="用户菜单"
                >
                  <Avatar name={user.name} size="sm" />
                </button>
              )}
            >
              {({ close }) => (
                <>
                  <div className="px-2 py-1.5">
                    <p className="truncate text-[13px] font-medium text-fg">{user.name}</p>
                    <p className="truncate text-[11px] text-fg-subtle">
                      {user.sno}
                      {currentWorkspace ? ` · ${roleLabel(currentWorkspace.role)}` : ''}
                    </p>
                  </div>
                  <DropdownDivider />
                  <Link to="/settings" onClick={close}>
                    <DropdownItem icon={<Settings className="size-4" />}>设置</DropdownItem>
                  </Link>
                  <Link to="/settings" onClick={close}>
                    <DropdownItem icon={<KeyRound className="size-4" />}>修改密码</DropdownItem>
                  </Link>
                  <DropdownDivider />
                  <DropdownItem
                    icon={<LogOut className="size-4" />}
                    onClick={() => {
                      close();
                      handleLogout();
                    }}
                  >
                    退出登录
                  </DropdownItem>
                </>
              )}
            </Dropdown>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] px-3 py-4 sm:px-5 sm:py-5 lg:px-6">
          <IosInstallBanner />
          <Outlet />
        </main>
      </div>

      {/* ---------------- 底部 5 格导航（<768px：4 高频 + 更多全功能抽屉） ---------------- */}
      <nav
        aria-label="底部导航"
        className={cn(
          'fixed inset-x-0 bottom-0 z-40 flex items-stretch border-t border-border bg-surface/95 backdrop-blur-md md:hidden',
          'h-[calc(var(--cp-bottombar-h)+var(--cp-safe-bottom))]',
          'pb-[var(--cp-safe-bottom)]',
        )}
      >
        {TAB_ITEMS.map((item) => {
          const active = isActivePath(pathname, item.to);
          const Icon = item.icon;
          return (
            <Link
              key={item.to}
              to={item.to}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors',
                active ? 'text-brand' : 'text-fg-subtle',
              )}
            >
              <span
                className={cn(
                  'relative flex h-7 w-11 items-center justify-center rounded-full transition-colors',
                  active && 'bg-brand-soft',
                )}
              >
                <Icon className="size-5" aria-hidden />
                {item.to === '/notices' ? (
                  <span className="absolute -right-1 -top-0.5">
                    <NoticeUnreadBadge />
                  </span>
                ) : null}
              </span>
              <span>{item.label}</span>
            </Link>
          );
        })}

        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          className={cn(
            'relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors',
            moreOpen || isMoreRouteActive ? 'text-brand' : 'text-fg-subtle',
          )}
          aria-expanded={moreOpen}
          aria-label="打开全部功能菜单"
        >
          <span
            className={cn(
              'flex h-7 w-11 items-center justify-center rounded-full transition-colors',
              (moreOpen || isMoreRouteActive) && 'bg-brand-soft',
            )}
          >
            <LayoutGrid className="size-5" aria-hidden />
          </span>
          <span>更多</span>
        </button>
      </nav>

      <QuickCommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} items={visibleNavItems} />

      <MobileMoreSheet
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        pathname={pathname}
        items={visibleNavItems}
        resolvedTheme={resolved}
        onToggleTheme={toggle}
        onLogout={handleLogout}
      />
    </div>
  );
}
