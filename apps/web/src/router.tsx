import { Link, Outlet, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { AppShell } from '@/components/AppShell';
import { buttonClass } from '@/components/ui/button';
import { CheckinActivityPage } from './routes/checkin.$activityId';
import { CheckinPage } from './routes/checkin';
import { DashboardPage } from './routes/index';
import { FilesPage } from './routes/files';
import { LoginPage } from './routes/login';
import { MembersPage } from './routes/members';
import { NoticesPage } from './routes/notices';
import { LeavePage } from './routes/leave';
import { ScorePage } from './routes/score';
import { AppOpenPage } from './routes/app-open';
import { ScreenPage } from './routes/screen.$activityId';
import { ScanStudentsPage } from './routes/scan-students';
import { OverviewPage } from './routes/overview';
import { AuditPage } from './routes/audit';
import { SettingsPage } from './routes/settings';
import { SignupPage } from './routes/signup';
import { TimetablePage } from './routes/timetable';
import { TodosPage } from './routes/todos';

/* -------------------------------------------------------------------------- */
/* 路由表                                                                      */
/*                                                                            */
/*  文件名与 URL 一一对应（业务 agent 只替换对应文件里的组件实现）：            */
/*    /login                → routes/login.tsx                                */
/*    /                     → routes/index.tsx         （AppShell 内）        */
/*    /checkin              → routes/checkin.tsx                              */
/*    /checkin/$activityId  → routes/checkin.$activityId.tsx                  */
/*    /screen/$activityId   → routes/screen.$activityId.tsx （独立全屏，无壳） */
/*    /signup               → routes/signup.tsx                               */
/*    /score                → routes/score.tsx                                */
/*    /files                → routes/files.tsx                                */
/*    /members              → routes/members.tsx                              */
/*    /notices              → routes/notices.tsx                              */
/*    /todos                → routes/todos.tsx                                */
/*    /timetable            → routes/timetable.tsx                            */
/*    /leave                → routes/leave.tsx                                */
/*    /settings             → routes/settings.tsx                             */
/* -------------------------------------------------------------------------- */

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
  component: LoginPage,
});

/**
 * `/app/*` —— 「请打开 App」的链接入口，同时兜住没装 App 的情况。
 *
 * ## 为什么要专门有个路由
 *
 * Android 的 App Links 声明的是 `https://…/app/...`（见 AndroidManifest 的
 * `pathPrefix="/app"`）。装了 App 的机器，系统在校验
 * `/.well-known/assetlinks.json` 通过后**直接把链接拦进 App**，这个路由根本不会被访问。
 *
 * 但没装 App 的机器（以及从微信里打开的链接）会真的落到网页上 ——
 * 如果不处理就是 404。所以这里把 `/app/signup` 重定向回 `/signup`，
 * 让「同一个链接在两种情况下都能用」。
 *
 * 放在受保护布局**之外**：重定向本身不需要登录，落点自己会做守卫。
 */
const appLinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/app/$',
  /*
    不在这里 redirect：Android 浏览器要先尝试唤起 App（见 app-open.tsx）。
    校验没通过的机器上，redirect 会让用户永远停在网页，看起来像深链失效。
  */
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

/** 请假：学生提交申请，班委/班长两签审批 */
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

/** 班委扫学生码：连续扫码代签（`?activityId=` 预选活动） */
const scanStudentsRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/scan-students',
  // 只声明一个可选的活动预选参数，好让 <Link>/navigate 的 search 有类型
  validateSearch: (search: Record<string, unknown>): { activityId?: string } => ({
    activityId: typeof search.activityId === 'string' ? search.activityId : undefined,
  }),
  component: ScanStudentsPage,
});

/** 管理总览：跨活动聚合（班委） */
const overviewRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/overview',
  component: OverviewPage,
});

/** 审计查询：action / actor / targetType 过滤 + 分页 */
const auditRoute = createRoute({
  getParentRoute: () => appLayoutRoute,
  path: '/audit',
  component: AuditPage,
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
    auditRoute,
  ]),
]);

/**
 * 路由级兜底错误页。
 *
 * 默认那个是英文的 `Something went wrong! Show Error`，学生和班委都看不懂，
 * 而且没有「重试」——真实最常见的成因是**部署瞬间**：HTML 已经指向新的 JS，
 * 但构建文件还没同步完，动态模块 404 后整页崩在这里。刷新一次通常就好了。
 */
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
            /*
              原来写死 `text-white`：深色主题里 brand 是亮蓝（hsl(217 91% 62%)），
              配对颜色 `--cp-brand-fg` 是近黑，白字贴上去几乎看不清。
              用 buttonClass 就自动跟着主题走。
            */
            className={buttonClass({ variant: 'primary', size: 'sm' })}
            onClick={() => {
              // 强制重新拉 HTML 与资源，绕过缓存里的旧 index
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

/**
 * 弱网降级（`W-O-13`）：`2g` / `slow-2g` 下关掉「悬停即预取」。
 *
 * `defaultPreload: 'intent'` 会在鼠标悬停/手指触摸链接时就拉下一屏的 chunk
 * —— 宽带下是好事（点了立刻有），弱网下是灾难：用户只是划过链接，
 * 几百 KB 就出去了，还会拖慢当前页。
 *
 * `effectiveType` 只在支持 Network Information API 的浏览器上有；
 * 不支持的（Safari）保持原样，它们本来也没有 `intent` 预取之外的额外开销。
 */
try {
  const conn = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
  const slow = conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g';
  if (slow) {
    router.options.defaultPreload = false;
  }
} catch {
  /* 探测失败保持默认 */
}

/**
 * 记账「浏览过几个路由」—— PWA 安装卡片的够格条件之一（`W-W-09`）。
 *
 * 订阅 `onResolved` 而不是在各路由组件里写：路由有 17 个，
 * 逐个加一行既容易漏，也会让以后新增路由忘记加。
 */
router.subscribe('onResolved', () => {
  void import('@/lib/pwa/register').then((m) => m.noteRouteVisit());
});
