import { IosInstallBanner } from '@/components/IosInstallBanner';
import { Link, Navigate, Outlet, useRouterState } from '@tanstack/react-router';
import {
  Bell,
  Building2,
  CalendarCheck,
  CalendarDays,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  CalendarX,
  FolderOpen,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Moon,
  Settings,
  Sun,
  Trophy,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useRealtimeBridge } from '@/lib/useRealtimeBridge';
import { useAuth } from '@/lib/auth';
import { NoticeUnreadBadge } from '@/features/notice/NoticeUnreadBadge';
import { cn } from '@/lib/cn';
import { useTheme } from '@/lib/theme';
import { Dropdown, DropdownDivider, DropdownItem, DropdownLabel } from './Dropdown';
import { Avatar } from './ui/avatar';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Skeleton } from './ui/skeleton';
import { Tooltip } from './ui/tooltip';

const SIDEBAR_KEY = 'cp_sidebar_collapsed';

export interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
}

/** 侧栏导航（桌面） */
export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: '工作台', icon: LayoutDashboard },
  { to: '/notices', label: '通知', icon: Bell },
  { to: '/todos', label: '待办', icon: CheckSquare },
  { to: '/timetable', label: '课表', icon: CalendarDays },
  { to: '/checkin', label: '签到', icon: CalendarCheck },
  { to: '/signup', label: '报名', icon: ClipboardList },
  { to: '/score', label: '积分', icon: Trophy },
  { to: '/files', label: '文件', icon: FolderOpen },
  { to: '/members', label: '成员', icon: Users },
  { to: '/settings', label: '设置', icon: Settings },
];

/**
 * 底部 Tab（<768px）：首页 / 签到 / 报名 / 积分 / 请假 / 我的。
 *
 * ## 为什么第一个必须是「首页」（2026-12-07 加）
 *
 * 原来 5 个 tab 里没有 `/`，而这 7 个页面**只能从 `/` 进**：
 * `/notices`（通知）、`/todos`（待办）、`/timetable`（课表）、
 * `/files`（网盘）、`/members`（成员）、`/overview`（总览）、`/audit`（审计）。
 *
 * 结果就是：手机上只要点进任何一个 tab，**就再也回不到首页**，
 * 首页那 7 个入口全部不可达。这不是体验问题，是功能断链。
 *
 * ## 为什么是 6 个而不是 5 个
 *
 * 砍掉任何一个都会再制造一个断链：
 *   · 砍「签到」→ 最高频功能要多点两层
 *   · 砍「报名」/「积分」/「请假」→ 又回到从首页绕
 *   · 砍「我的」→ 设置/个人信息没了入口（它不只是导航，是账号页）
 *
 * 360px 宽 / 6 项 = 每项 60px，图标 20px + 10px 文字放得下。
 *
 * ## 「请假」为什么挤掉了「文件」
 *
 * 交假条、看审批是学生在手机上真会做的事；传文件基本都在电脑上完成，
 * 桌面侧栏仍然保留「文件」入口，手机从首页也能进。
 */
export const TAB_ITEMS: NavItem[] = [
  { to: '/', label: '首页', icon: LayoutDashboard },
  { to: '/checkin', label: '签到', icon: CalendarCheck },
  { to: '/signup', label: '报名', icon: ClipboardList },
  { to: '/score', label: '积分', icon: Trophy },
  { to: '/leave', label: '请假', icon: CalendarX },
  { to: '/settings', label: '我的', icon: Users },
];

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

function isActivePath(pathname: string, to: string): boolean {
  if (to === '/') return pathname === '/';
  return pathname === to || pathname.startsWith(`${to}/`);
}

/**
 * 顶栏标题补充表（`NAV_ITEMS` 之外的路由）。
 *
 * `NAV_ITEMS` 只有侧栏那 10 个入口；`/leave`、`/overview`、`/audit`、
 * `/scan-students`、`/screen/<id>` 这些「从首页进」的页面以前全都命中
 * `?? 'ClassPlus'`，于是顶栏显示的是**应用名**而不是页面名 ——
 * 用户看不出自己在哪一页（截图里 `/leave` 顶栏就是 "ClassPlus"）。
 * 键取 `router.tsx` 里路径的第一段。
 */
const EXTRA_TITLES: Record<string, string> = {
  '/leave': '请假',
  '/overview': '总览',
  '/audit': '审计',
  '/scan-students': '扫学生码',
  '/screen': '投屏',
  '/checkin': '签到',
};

function routeLabel(pathname: string): string {
  const nav = NAV_ITEMS.find((item) => isActivePath(pathname, item.to));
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
  // 默认：≥1280 展开，768–1279 收起
  return typeof window !== 'undefined' ? window.innerWidth < 1280 : false;
}

function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cn('flex items-center gap-2', compact && 'justify-center')}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-brand text-brand-fg">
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
 * 应用外壳：侧栏（桌面）+ 顶栏 + 内容 + 底部 Tab（移动）。
 * 受保护页面的统一守卫也在这里：未登录 → /login。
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

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [collapsed]);

  /*
    实时通道：AppShell 只在登录态下渲染，所以这里挂载等价于
    "登录后开始收事件、退出即停"。事件只做 query 失效，不改本地数据。
  */
  useRealtimeBridge(status === 'authenticated');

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
    return <Navigate to="/login" replace />;
  }

  const activeLabel = routeLabel(pathname);

  return (
    <div className="min-h-screen bg-bg">
      {/* ---------------- 侧栏（≥768px） ---------------- */}
      <aside
        className={cn(
          'fixed bottom-0 left-0 z-40 hidden flex-col border-r border-border bg-surface transition-[width] duration-200 md:flex',
          // 顶部让位：安全区 + 新版本横幅（横幅 fixed 在最上面，见 UpdatePrompt）
          'top-[var(--cp-banner-h)]',
          collapsed ? 'w-[var(--cp-sidebar-w-collapsed)]' : 'w-[var(--cp-sidebar-w)]',
        )}
      >
        <div
          className={cn(
            // 和 header 同样的「高度含安全区 + padding-top 吃安全区」写法，
            // 这样侧栏品牌行与顶栏标题行等高、两条下边框能对齐（壳内 edge-to-edge 下才看得出来）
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

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
            const active = isActivePath(pathname, item.to);
            const Icon = item.icon;
            const link = (
              <Link
                key={item.to}
                to={item.to}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-[13px] font-medium transition-colors',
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
          // 底部留白 = 底栏高度 + 安全区 + 一点呼吸空间。
          // 用 `--cp-safe-bottom` 而不是 `env()` —— 壳内 env() 恒为 0，
          // 底栏会压在手势条上（见 styles.css 里该变量的注释）。
          'pb-[calc(var(--cp-bottombar-h)+var(--cp-safe-bottom)+1rem)] md:pb-0',
          // 新版本横幅是 fixed 的，内容区要自己让出那 36px
          'pt-[var(--cp-banner-h)]',
          collapsed ? 'md:pl-[var(--cp-sidebar-w-collapsed)]' : 'md:pl-[var(--cp-sidebar-w)]',
        )}
      >
        {/*
          顶栏必须自己接住顶部安全区。

          原来只有 `h-[var(--cp-topbar-h)]`，靠"系统替它让位"才没出问题 ——
          但那只在**非 edge-to-edge** 的壳里成立。壳改成 edge-to-edge 之后
          （2026-12-08，为了修状态栏颜色不统一），内容会从屏幕最顶上开始画，
          标题就会钻到状态栏/刘海下面。

          写法：高度 = 顶栏高 + 安全区，padding-top = 安全区。
          `box-sizing: border-box` 下内容区仍然是顶栏高，居中不受影响。
          浏览器里 `--cp-safe-top` 为 0，等价于原来的写法。
        */}
        <header
          className={cn(
            'sticky z-30 flex items-center gap-2 border-b border-border bg-surface/85 px-3 backdrop-blur-md sm:px-4',
            // 吸顶位置 = 横幅高度。**不含安全区**：下面的 h-/pt- 已经把安全区算进自身，
            // 再加一次会让标题在壳内多下沉一个刘海高度。
            'top-[var(--cp-banner-h)]',
            'h-[calc(var(--cp-topbar-h)+var(--cp-safe-top))]',
            'pt-[var(--cp-safe-top)]',
          )}
        >
          <div className="flex min-w-0 items-center gap-2 md:hidden">
            <BrandMark compact />
          </div>
          <h2 className="hidden min-w-0 truncate text-[14px] font-medium text-fg md:block">{activeLabel}</h2>

          <div className="ml-auto flex items-center gap-1.5">
            {/* 工作区切换 */}
            {workspaces.length > 0 ? (
              <Dropdown
                widthClass="w-64"
                trigger={({ toggle: t }) => (
                  <button
                    type="button"
                    onClick={t}
                    className="flex max-w-[11rem] items-center gap-1.5 rounded-[10px] border border-border bg-surface px-2 py-1.5 text-left transition-colors hover:border-border-strong"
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
                className="rounded-[10px] p-2 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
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

            <span className="ml-0.5 hidden items-center gap-1.5 rounded-full border border-border px-2 py-1 text-[11px] text-fg-muted sm:flex">
              <span className="size-1.5 rounded-full bg-success" aria-hidden />
              在线
            </span>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] px-3 py-4 sm:px-4 sm:py-5">
          {/*
            iOS 未安装时的引导条。只在这一种宿主显示 ——
            判断逻辑全在组件里，这里不做任何 if（避免两处判定漂移）。
          */}
          <IosInstallBanner />
          <Outlet />
        </main>
      </div>

      {/* ---------------- 底部 Tab（<768px） ---------------- */}
      <nav
        aria-label="底部导航"
        className={cn(
          /**
           * 高度必须**包含**安全区，不能只靠 `pb-`。
           *
           * 原来写的是 `h-[60px]` + `pb-[env(safe-area-inset-bottom)]`，
           * 而 Tailwind 默认 `box-sizing: border-box` —— padding 会吃掉这 60px，
           * iOS 上（inset 34px）tab 内容被压到 26px，图标和文字挤在一起。
           *
           * 正确写法：整条 nav 的高度 = 底栏高 + 安全区，内容区自己保持 60px。
           */
          'fixed inset-x-0 bottom-0 z-40 flex items-stretch border-t border-border bg-surface md:hidden',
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
                'flex flex-1 flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors',
                active ? 'text-brand' : 'text-fg-subtle',
              )}
            >
              <Icon className="size-5" aria-hidden />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

    </div>
  );
}
