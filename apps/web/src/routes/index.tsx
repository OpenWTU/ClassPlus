import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  Activity,
  ArrowRight,
  CalendarCheck,
  ClipboardList,
  Database,
  FolderOpen,
  RefreshCw,
  Settings as SettingsIcon,
  Trophy,
  Users,
  Bell,
  CheckSquare,
  CalendarDays,
  CalendarX,
  LayoutDashboard,
  ScrollText,
} from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import { InstallCard } from '@/components/InstallCard';
import { StatCard } from '@/components/StatCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ViewAsSwitcher } from '@/features/workspace/ViewAsSwitcher';
import { cn } from '@/lib/cn';
import { queryKeys } from '@/lib/query';

interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  db: 'ok' | 'down';
  uptimeSec: number;
  time: string;
}

const ROLE_LABEL: Record<string, string> = {
  class_admin: '班长',
  class_officer: '班委',
  student: '同学',
  guest: '访客',
  platform_admin: '平台管理员',
  cross_class_admin: '跨班管理员',
};

const QUICK_LINKS = [
  { to: '/notices', label: '通知', desc: '班级公告与已读', icon: Bell },
  { to: '/todos', label: '待办', desc: '个人与班级任务', icon: CheckSquare },
  { to: '/timetable', label: '课表', desc: '本周课程安排', icon: CalendarDays },
  { to: '/checkin', label: '签到', desc: '扫码 / 定位签到', icon: CalendarCheck },
  { to: '/leave', label: '请假', desc: '申请与审批请假', icon: CalendarX },
  { to: '/signup', label: '报名', desc: '活动组别与候补', icon: ClipboardList },
  { to: '/score', label: '积分', desc: '明细与排名', icon: Trophy },
  { to: '/files', label: '文件', desc: '班务 / 公共资料', icon: FolderOpen },
  { to: '/members', label: '成员', desc: '花名册与职务', icon: Users },
  { to: '/settings', label: '设置', desc: '账号与偏好', icon: SettingsIcon },
] as const;

/**
 * 班委专属入口。
 *
 * 这两个页面（管理总览、审计查询）此前**只有知道 URL 才进得去**，
 * 界面上没有任何链接——功能做完了却没人找得到。放在这里补上入口。
 *
 * 学生不渲染这两项：后端本来就会 403，没必要让人点进去再被拒。
 */
/** 班委及以上：总览（后端 `assertOfficer`） */
const OFFICER_LINKS = [
  { to: '/overview', label: '总览', desc: '今日考勤与风险', icon: LayoutDashboard },
] as const;

/** 班长及以上：审计日志（后端 `@RequireRole('class_admin')`） */
const ADMIN_LINKS = [
  { to: '/audit', label: '审计', desc: '谁改了什么', icon: ScrollText },
] as const;

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了';
  if (hour < 11) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时`;
  return `${Math.floor(sec / 86400)} 天`;
}

/** 受保护路由：工作台 `/` */
export function DashboardPage() {
  const { user, workspaces, currentWorkspace, platform } = useAuth();

  const health = useQuery({
    queryKey: queryKeys.health,
    queryFn: () => api.get<HealthResponse>('/health', { auth: false }),
    refetchInterval: 60_000,
    retry: 0,
  });

  const managedCount = workspaces.filter((ws) => ws.canManage).length;
  const online = health.data?.ok === true;

  return (
    <div className="space-y-4">
      {/* 构件 2 · PageStrip：工作台的「头」保持轻，一屏重心让给下方今日流水 */}
      <PageHeader
        compact
        title={`${greeting()}，${user?.name ?? '同学'}`}
        description={
          currentWorkspace
            ? `${currentWorkspace.name} · ${currentWorkspace.code}`
            : '还没有加入任何班级工作区'
        }
      />

      {/* 概览指标 */}
      {/*
        三张卡，不再有「服务状态」。

        原来第 4 张卡是「服务状态 / 正常 / API v0.1.0」，而右栏下面还有一个
        **同名卡片**「服务状态」（API 运行正常 / 数据库已连接 / 版本 / 运行时长 /
        检测时间 / 刷新按钮）—— 同一屏里同一个指标出现两次，其中一次还是残缺版。
        详细的那个信息更全，留它；统计条这里撤掉，`.col-span-2` 让手机端
        第三张卡占满整行，而不是孤零零挂在左下角。
      */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3">
        <StatCard label="我的工作区" value={workspaces.length} unit="个" icon={<Users className="size-4" />} />
        <StatCard
          label="可管理班级"
          value={managedCount}
          unit="个"
          tone="accent"
          icon={<SettingsIcon className="size-4" />}
          hint={platform ? '含平台权限' : undefined}
        />
        <StatCard
          label="当前身份"
          value={currentWorkspace ? ROLE_LABEL[currentWorkspace.role] ?? currentWorkspace.role : '—'}
          tone="success"
          icon={<Users className="size-4" />}
          hint={currentWorkspace?.duty ?? undefined}
          className="col-span-2 lg:col-span-1"
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        {/* 快捷入口 */}
        <Card className="h-fit">
          <CardHeader>
            <div>
              <CardTitle>快捷入口</CardTitle>
              <p className="mt-0.5 text-[12px] text-fg-muted">常用班务，一键直达</p>
            </div>
            {currentWorkspace?.canManage ? (
              <Badge tone="brand">可管理</Badge>
            ) : currentWorkspace?.canOfficer ? (
              <Badge tone="outline">班委</Badge>
            ) : null}
          </CardHeader>
          <CardContent>
            {/*
              窄屏（<480px）单列、中等屏两列、桌面三列。

              原来是硬编码 `grid-cols-2 sm:grid-cols-3`：320~430px 的机器上
              每格只有约 150px，图标 32 + 内边距 20 之后留给文字不到 90px，
              于是 10 个入口的副标题全被截成「班级…」「个人…」「扫码…」
              （320px 截图上最惨，"班务 …" 只剩两个字），副标题等于没有。

              单列后每行占满宽度，副标题完整；条数多但行高 52px，
              整块比原来 5 行 × 2 列堆叠出来的高度只多一点，可读性完全不同。
            */}
            <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 min-[480px]:gap-2.5 lg:grid-cols-3">
              {[
                ...QUICK_LINKS,
                ...(currentWorkspace?.canOfficer || currentWorkspace?.canManage ? OFFICER_LINKS : []),
                ...(currentWorkspace?.canManage ? ADMIN_LINKS : []),
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={cn(
                      'group flex items-center gap-2.5 rounded-[10px] border border-border bg-surface px-2.5 py-2 transition-colors',
                      'hover:border-brand/35 hover:bg-brand-soft/40',
                    )}
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-brand-soft text-brand">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-fg">{item.label}</span>
                      {/*
                        单列时副标题完整显示；只有在「两列及以上的窄格」里才需要截断兜底，
                        所以它跟着列数走而不是跟着视口走 —— 用 min-[480px] 收窄字号。
                      */}
                      <span className="block truncate text-[11px] text-fg-subtle">{item.desc}</span>
                    </span>
                    <ArrowRight className="size-3.5 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5" />
                  </Link>
                );
              })}
            </div>
          </CardContent>
        </Card>

        <div className="space-y-4">
          {/* 当前班级 */}
          <Card>
            <CardHeader>
              <CardTitle>当前班级</CardTitle>
              <Badge tone={currentWorkspace?.canManage ? 'brand' : 'neutral'}>
                {currentWorkspace ? ROLE_LABEL[currentWorkspace.role] ?? currentWorkspace.role : '未加入'}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {currentWorkspace ? (
                <>
                  <div>
                    <p className="text-[15px] font-semibold text-fg">{currentWorkspace.name}</p>
                    <p className="font-mono text-[12px] text-fg-subtle">{currentWorkspace.code}</p>
                  </div>
                  <Progress
                    value={workspaces.findIndex((ws) => ws.slug === currentWorkspace.slug) + 1}
                    max={Math.max(workspaces.length, 1)}
                    size="sm"
                    label={`工作区 ${workspaces.findIndex((ws) => ws.slug === currentWorkspace.slug) + 1} / ${workspaces.length}`}
                  />
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    <Badge tone="outline">{currentWorkspace.duty ?? '未设职务'}</Badge>
                    {/*
                      班务区写权限是**班委**的，不是班长专属。
                      原来用 canManage 判断，学委/团支书等委员看不到这个徽章，
                      会以为自己没有班务写入权。
                    */}
                    {currentWorkspace.canOfficer || currentWorkspace.canManage ? (
                      <Badge tone="accent">班务可写</Badge>
                    ) : null}
                    {platform ? <Badge tone="warning">平台管理员</Badge> : null}
                  </div>
                  <div className="border-t border-border pt-2.5">
                    <ViewAsSwitcher />
                  </div>
                </>
              ) : (
                <p className="text-[13px] text-fg-muted">
                  暂无班级绑定。若你是新生，请联系班长在花名册中为你建号入班。
                </p>
              )}
            </CardContent>
          </Card>

          {/* 服务状态 */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                <Activity className="size-4 text-fg-subtle" aria-hidden />
                服务状态
              </CardTitle>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="刷新状态"
                onClick={() => void health.refetch()}
              >
                <RefreshCw className={cn('size-3.5', health.isFetching && 'animate-cp-spin')} />
              </Button>
            </CardHeader>
            <CardContent className="space-y-2">
              {health.isLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-4 w-40" />
                </div>
              ) : health.isError ? (
                <p className="text-[12px] text-danger">无法连接 API（{'/api/health'}）</p>
              ) : (
                <>
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'size-2 rounded-full',
                        online ? 'bg-success' : 'bg-danger',
                      )}
                      aria-hidden
                    />
                    <span className="text-[13px] font-medium text-fg">
                      {online ? 'API 运行正常' : 'API 异常'}
                    </span>
                    <span className="ml-auto font-mono text-[11px] text-fg-subtle">
                      {health.data?.service}
                    </span>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12px]">
                    <dt className="flex items-center gap-1 text-fg-subtle">
                      <Database className="size-3" aria-hidden /> 数据库
                    </dt>
                    <dd className={health.data?.db === 'ok' ? 'text-success' : 'text-danger'}>
                      {health.data?.db === 'ok' ? '已连接' : '不可用'}
                    </dd>
                    <dt className="text-fg-subtle">版本</dt>
                    <dd className="font-mono text-fg">{health.data?.version ?? '—'}</dd>
                    <dt className="text-fg-subtle">运行时长</dt>
                    <dd className="text-fg">
                      {typeof health.data?.uptimeSec === 'number' ? formatUptime(health.data.uptimeSec) : '—'}
                    </dd>
                    <dt className="text-fg-subtle">检测时间</dt>
                    <dd className="truncate text-fg">
                      {health.data?.time ? new Date(health.data.time).toLocaleTimeString() : '—'}
                    </dd>
                  </dl>
                </>
              )}
            </CardContent>
          </Card>

          {/*
            「把 ClassPlus 装到桌面」—— 放在最后一格，用户往下划才看到。

            位置是刻意的：首屏弹安装提示是最招人烦的 PWA 反模式。
            卡片自己判断够不够格（签到过 1 次 / 浏览过 2 个路由 / 没说过"以后再说"），
            不够格时整块不渲染（详见 components/InstallCard.tsx）。
          */}
          <InstallCard />
        </div>
      </div>
    </div>
  );
}
