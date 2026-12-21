import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  Activity,
  ArrowRight,
  Bell,
  CalendarCheck,
  CalendarDays,
  CalendarX,
  Database,
  RefreshCw,
  Settings as SettingsIcon,
  Users,
} from 'lucide-react';
import { ALL_NAV_ITEMS, NAV_GROUP_LABELS, filterNavByRole, type NavItem } from '@/components/nav-config';
import { InstallCard } from '@/components/InstallCard';
import { PageHeader } from '@/components/PageHeader';
import { StatCard } from '@/components/StatCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { NoticeUnreadBadge } from '@/features/notice/NoticeUnreadBadge';
import { ViewAsSwitcher } from '@/features/workspace/ViewAsSwitcher';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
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

/** 首页顶部 4 个最高频的一键直达场景卡（符合学生与班委日常直觉） */
const HERO_ACTIONS = [
  {
    to: '/checkin',
    label: '立即签到',
    desc: '扫码或定位快速打卡',
    icon: CalendarCheck,
    primary: true,
  },
  {
    to: '/timetable',
    label: '今日课表',
    desc: '查看本周课程与教室',
    icon: CalendarDays,
    primary: false,
  },
  {
    to: '/leave',
    label: '请假审批',
    desc: '提交假条或查看进度',
    icon: CalendarX,
    primary: false,
  },
  {
    to: '/notices',
    label: '班级通知',
    desc: '重要公告与已读回执',
    icon: Bell,
    primary: false,
  },
] as const;

const GROUP_ORDER: NavItem['group'][] = ['daily', 'class', 'manage'];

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

/** 受保护路由：工作台 `/`（多端任务导向首页） */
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
  const visibleItems = filterNavByRole(
    ALL_NAV_ITEMS.filter((item) => item.to !== '/'),
    {
      canOfficer: currentWorkspace?.canOfficer,
      canManage: currentWorkspace?.canManage,
    },
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      <PageHeader
        compact
        title={`${greeting()}，${user?.name ?? '同学'}`}
        description={
          currentWorkspace
            ? `${currentWorkspace.name} · ${currentWorkspace.code}`
            : '还没有加入任何班级工作区'
        }
      />

      {/* 高频一步直达区：首屏最显眼位置解决 80% 日常操作 */}
      <section aria-label="高频快捷操作" className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {HERO_ACTIONS.map((action) => {
          const Icon = action.icon;
          return (
            <Link
              key={action.to}
              to={action.to}
              className={cn(
                'group relative flex min-h-[76px] items-center gap-3 rounded-2xl border p-3.5 transition-all active:scale-[0.99]',
                action.primary
                  ? 'border-brand/30 bg-brand text-brand-fg shadow-card hover:bg-brand-hover'
                  : 'border-border bg-surface text-fg shadow-xs hover:border-brand/35 hover:bg-surface-hover/50',
              )}
            >
              <span
                className={cn(
                  'flex size-10 shrink-0 items-center justify-center rounded-xl',
                  action.primary ? 'bg-white/15 text-white' : 'bg-brand-soft text-brand',
                )}
              >
                <Icon className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[14px] font-semibold">
                  <span className="truncate">{action.label}</span>
                  {action.to === '/notices' ? <NoticeUnreadBadge /> : null}
                </span>
                <span
                  className={cn(
                    'mt-0.5 block truncate text-[11px]',
                    action.primary ? 'text-white/80' : 'text-fg-subtle',
                  )}
                >
                  {action.desc}
                </span>
              </span>
              <ArrowRight
                className={cn(
                  'hidden size-4 shrink-0 transition-transform group-hover:translate-x-0.5 sm:block',
                  action.primary ? 'text-white/80' : 'text-fg-subtle',
                )}
                aria-hidden
              />
            </Link>
          );
        })}
      </section>

      {/* 概览指标 */}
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

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] [&>*]:min-w-0">
        {/* 分组功能大厅 */}
        <Card className="h-fit">
          <CardHeader>
            <div>
              <CardTitle>全部功能</CardTitle>
              <p className="mt-0.5 text-[12px] text-fg-muted">按使用场景清晰分组，桌面端也可按 ⌘K 搜索直达</p>
            </div>
            {currentWorkspace?.canManage ? (
              <Badge tone="brand">可管理</Badge>
            ) : currentWorkspace?.canOfficer ? (
              <Badge tone="outline">班委</Badge>
            ) : null}
          </CardHeader>
          <CardContent className="space-y-4">
            {GROUP_ORDER.map((group) => {
              const items = visibleItems.filter((it) => it.group === group);
              if (items.length === 0) return null;
              return (
                <div key={group} className="space-y-2">
                  <p className="text-[11px] font-medium tracking-wide text-fg-subtle">
                    {NAV_GROUP_LABELS[group]}
                  </p>
                  <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 sm:gap-2.5 xl:grid-cols-3">
                    {items.map((item) => {
                      const Icon = item.icon;
                      return (
                        <Link
                          key={item.to}
                          to={item.to}
                          className={cn(
                            'group flex min-h-[54px] items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 transition-colors',
                            'hover:border-brand/35 hover:bg-brand-soft/40',
                          )}
                        >
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
                            <Icon className="size-4" aria-hidden />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5 truncate text-[13px] font-medium text-fg">
                              <span className="truncate">{item.label}</span>
                              {item.to === '/notices' ? <NoticeUnreadBadge /> : null}
                            </span>
                            <span className="block truncate text-[11px] text-fg-subtle">{item.desc}</span>
                          </span>
                          <ArrowRight className="size-3.5 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5" />
                        </Link>
                      );
                    })}
                  </div>
                </div>
              );
            })}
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

          <InstallCard />
        </div>
      </div>
    </div>
  );
}
