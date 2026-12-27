import { Suspense, lazy, type ComponentType } from 'react';
import { Link, Outlet, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import type { RouteComponent } from '@tanstack/react-router';
import { AppShell } from '@/components/AppShell';
import { noteRouteVisit } from '@/lib/pwa/register';
import { RouteErrorBoundary } from '@/components/RouteErrorBoundary';
import { buttonClass } from '@/components/ui/button';

/* -------------------------------------------------------------------------- */
/* 路由级代码分割（Code Splitting）                                             */
/*                                                                            */
/* 重构说明：原实现在顶层静态 import 全部 18 个路由页，导致首屏单包高达 1.42MB。  */
/* 改为按需 lazy 加载 + 统一 Suspense 骨架屏，首屏仅加载当前路由与公共框架。     */
/* -------------------------------------------------------------------------- */

function RouteFallback() {
  return (
    <div className="flex min-h-[45vh] items-center justify-center px-6">
      <div className="flex items-center gap-2.5 text-[13px] text-fg-muted">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-border border-t-brand" />
        <span>页面加载中…</span>
      </div>
    </div>
  );
}

function lazyRoute(loader: () => Promise<ComponentType<Record<string, never>>>): RouteComponent {
  const LazyComp = lazy(async () => ({ default: await loader() }));
  return function LazyRouteWrapper() {
    return (
      <RouteErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
          <LazyComp />
        </Suspense>
      </RouteErrorBoundary>
    );
  };
}

const LoginPage = lazyRoute(() => import('./routes/login').then((m) => m.LoginPage));
const AppOpenPage = lazyRoute(() => import('./routes/app-open').then((m) => m.AppOpenPage));
const ScreenPage = lazyRoute(() => import('./routes/screen.$activityId').then((m) => m.ScreenPage));
const DashboardPage = lazyRoute(() => import('./routes/index').then((m) => m.DashboardPage));
const CheckinPage = lazyRoute(() => import('./routes/checkin').then((m) => m.CheckinPage));
const CheckinActivityPage = lazyRoute(() =>
  import('./routes/checkin.$activityId').then((m) => m.CheckinActivityPage),
);
const SignupPage = lazyRoute(() => import('./routes/signup').then((m) => m.SignupPage));
const ScorePage = lazyRoute(() => import('./routes/score').then((m) => m.ScorePage));
const FilesPage = lazyRoute(() => import('./routes/files').then((m) => m.FilesPage));
const MembersPage = lazyRoute(() => import('./routes/members').then((m) => m.MembersPage));
const NoticesPage = lazyRoute(() => import('./routes/notices').then((m) => m.NoticesPage));
const TodosPage = lazyRoute(() => import('./routes/todos').then((m) => m.TodosPage));
const TimetablePage = lazyRoute(() => import('./routes/timetable').then((m) => m.TimetablePage));
const LeavePage = lazyRoute(() => import('./routes/leave').then((m) => m.LeavePage));
const SettingsPage = lazyRoute(() => import('./routes/settings').then((m) => m.SettingsPage));
const ScanStudentsPage = lazyRoute(() =>
  import('./routes/scan-students').then((m) => m.ScanStudentsPage),
);
const OverviewPage = lazyRoute(() => import('./routes/overview').then((m) => m.OverviewPage));
const AuditPage = lazyRoute(() => import('./routes/audit').then((m) => m.AuditPage));
const ArchivePage = lazyRoute(() => import('./routes/archive').then((m) => m.ArchivePage));

function NotFoundPage() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-center">
      <p className="text-[40px] font-semibold leading-none text-brand">404</p>
      <p className="text-[15px] font-medium text-fg">页面不存在</p>
      <p className="max-w-xs text-[13px] text-fg-muted">链接可能已失效，或者你没有该页面的访问权限。</p>
      <Link to="/" className={buttonClass({ variant: 'outline', size: 'md', className: 'mt-1' })}>
        返回工作台
      </Link>
    </div>
  );
}

const rootRoute = createRootRoute({
  component: () => <Outlet />,
  notFoundComponent: NotFoundPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  // 扫码签到等受保护地址被登录守卫拦截时携带完整回跳地址；登录后原样返回
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => ({
    redirect: typeof search.redirect === 'string' ? search.redirect : undefined,
  }),
  component: LoginPage,
});

const appLinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/app/$',
  component: AppOpenPage,
});

/** 受保护布局：AppShell 内部完成登录守卫 + 侧栏/底栏 */
const appLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  component: AppShell,
});

const dashboardRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/',
  component: DashboardPage,
});

const checkinRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/checkin',
  component: CheckinPage,
});

const checkinActivityRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/checkin/$activityId',
  component: CheckinActivityPage,
});

/** 签到大屏：挂在 rootRoute 下（不进 AppShell），独立全屏、无导航壳 */
const screenRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/screen/$activityId',
  component: ScreenPage,
});

const signupRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/signup',
  component: SignupPage,
});

const scoreRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/score',
  component: ScorePage,
});

const filesRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/files',
  component: FilesPage,
});

const membersRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/members',
  component: MembersPage,
});

const noticesRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/notices',
  component: NoticesPage,
});

const todosRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/todos',
  component: TodosPage,
});

const timetableRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/timetable',
  component: TimetablePage,
});

const leaveRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/leave',
  component: LeavePage,
});

const settingsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/settings',
  component: SettingsPage,
});

const scanStudentsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/scan-students',
  validateSearch: (search: Record<string, unknown>): { activityId?: string } => ({
    activityId: typeof search.activityId === 'string' ? search.activityId : undefined,
  }),
  component: ScanStudentsPage,
});

const overviewRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/overview',
  component: OverviewPage,
});

const auditRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/audit',
  component: AuditPage,
});

const archiveRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/archive',
  component: ArchivePage,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  screenRoute,
  appLinkRoute,
  appLayoutRoute.addChildren([
    dashboardRoute,
    checkinRoute,
    checkinActivityRoute,
    signupRoute,
    scoreRoute,
    filesRoute,
    membersRoute,
    noticesRoute,
    todosRoute,
    timetableRoute,
    leaveRoute,
    settingsRoute,
    scanStudentsRoute,
    overviewRoute,
    archiveRoute,
    auditRoute,
  ]),
]);

function RouterError({ error, reset }: { error: unknown; reset: () => void }) {
  const text = error instanceof Error ? error.message : '';
  const likelyStale = /dynamically imported module|Importing a module script failed|Loading chunk/i.test(text);
  return (
    <div className="grid min-h-dvh place-items-center bg-bg px-6">
      <div className="w-full max-w-sm space-y-3 text-center">
        <p className="text-[15px] font-semibold text-fg">页面加载失败</p>
        <p className="text-[13px] leading-relaxed text-fg-muted">
          {likelyStale
            ? '系统刚更新了一版，你手里的还是旧页面。刷新一下就好。'
            : '出了一点问题，刷新重试通常能解决。'}
        </p>
        <div className="flex items-center justify-center gap-2 pt-1">
          <button
            type="button"
            className={buttonClass({ variant: 'primary', size: 'sm' })}
            onClick={() => {
              window.location.reload();
            }}
          >
            刷新页面
          </button>
          <button
            type="button"
            className="rounded-[10px] border border-border px-4 py-2 text-[13px] font-medium text-fg"
            onClick={reset}
          >
            重试
          </button>
        </div>
        {text ? (
          <p className="break-all pt-2 text-[11px] text-fg-subtle">{text.slice(0, 200)}</p>
        ) : null}
      </div>
    </div>
  );
}

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 15_000,
  scrollRestoration: true,
  defaultErrorComponent: RouterError,
});

try {
  const conn = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
  const slow = conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g';
  if (slow) {
    router.options.defaultPreload = false;
  }
} catch {
  /* 探测失败保持默认 */
}

router.subscribe('onResolved', () => {
  noteRouteVisit();
});
