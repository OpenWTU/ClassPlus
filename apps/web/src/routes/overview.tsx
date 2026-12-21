import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  AlertTriangle,
  Archive,
  CalendarDays,
  ChevronRight,
  Lock,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import {
  Badge,
  Button,
  buttonClass,
  Card,
  EmptyState,
  InlineNotice,
  MetricStrip,
  PageContainer,
  Progress,
  SectionBlock,
  Skeleton,
} from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { OverviewDigestSection } from '@/features/overview/OverviewDigestSection';
import { queryKeys } from '@/lib/query';

const ACTIVITY_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  open: '进行中',
  paused: '已暂停',
  closed: '已结束',
  cancelled: '已取消',
  archived: '已归档',
};

const RISK_KIND_LABEL: Record<string, string> = {
  shared_device: '手机共用',
  out_of_fence: '围栏外',
  impossible_speed: '位移异常',
  low_gps_accuracy: '定位精度低',
};

interface OverviewActivityRow {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  status: string;
  arrived: number | null;
  total: number | null;
  pending: number | null;
}

interface OverviewRiskRow {
  id: string;
  kind: string;
  kindLabel: string;
  personSno: string;
  personName: string;
  at: string;
}

interface OverviewView {
  activitiesTotal: number | null;
  activitiesActive: number | null;
  todayRecords: number | null;
  todayRisks: number | null;
  pendingReview: number | null;
  attendancePercent: number | null;
  dueTotal: number | null;
  checkedTotal: number | null;
  recentActivities: OverviewActivityRow[];
  recentRisks: OverviewRiskRow[];
  hasRecentActivities: boolean;
  hasRecentRisks: boolean;
}

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null;
}

function numOf(...candidates: unknown[]): number | null {
  for (const value of candidates) {
    if (value === null || value === undefined || value === '') continue;
    const n = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function strOf(...candidates: unknown[]): string {
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function normalizeActivity(item: unknown, index: number): OverviewActivityRow {
  const row = isRec(item) ? item : {};
  const present = numOf(row.present, row.presentCount);
  const late = numOf(row.late, row.lateCount);
  const arrived = numOf(
    row.arrived,
    row.checkedTotal,
    row.checked,
    row.checkinCount,
    present !== null ? present + (late ?? 0) : null,
  );
  return {
    id: strOf(row.id, row.activityId) || `activity-${index}`,
    title: strOf(row.title, row.name) || '未命名活动',
    startAt: strOf(row.startAt, row.start, row.at),
    endAt: strOf(row.endAt, row.end),
    status: strOf(row.status) || 'open',
    arrived,
    total: numOf(row.total, row.dueTotal, row.rosterSize, row.totalMembers),
    pending: numOf(row.pending, row.pendingReview),
  };
}

function normalizeRisk(item: unknown, index: number): OverviewRiskRow {
  const row = isRec(item) ? item : {};
  const kind = strOf(row.kind, row.type);
  return {
    id: strOf(row.id) || `risk-${index}`,
    kind,
    kindLabel: strOf(row.kindLabel, RISK_KIND_LABEL[kind], kind, row.typeLabel) || '风险',
    personSno: strOf(row.personSno, row.sno, row.actorSno),
    personName: strOf(row.personName, row.name, row.displayName),
    at: strOf(row.at, row.createdAt, row.time),
  };
}

function normalizeOverview(raw: unknown): OverviewView {
  const data = isRec(raw) ? raw : {};
  const dueTotal = numOf(data.dueTotal);
  const checkedTotal = numOf(data.checkedTotal);
  const rate = numOf(data.attendanceRate);

  let attendancePercent: number | null = null;
  if (dueTotal !== null && dueTotal > 0 && checkedTotal !== null) {
    attendancePercent = Math.min(100, Math.max(0, (checkedTotal / dueTotal) * 100));
  } else if (rate !== null) {
    attendancePercent = rate <= 1 ? rate * 100 : rate;
    attendancePercent = Math.min(100, Math.max(0, attendancePercent));
  }

  return {
    activitiesTotal: numOf(data.activitiesTotal, data.totalActivities),
    activitiesActive: numOf(data.activitiesActive, data.activeActivities),
    todayRecords: numOf(data.todayRecords, data.recordsToday),
    todayRisks: numOf(data.todayRisks, data.risksToday),
    pendingReview: numOf(data.pendingReview, data.pending),
    attendancePercent,
    dueTotal,
    checkedTotal,
    recentActivities: listOf(data.recentActivities).slice(0, 5).map(normalizeActivity),
    recentRisks: listOf(data.recentRisks).slice(0, 5).map(normalizeRisk),
    hasRecentActivities: Array.isArray(data.recentActivities),
    hasRecentRisks: Array.isArray(data.recentRisks),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

function toDate(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function fmtDateTime(value: string): string {
  const date = toDate(value);
  if (!date) return '时间待定';
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fmtRange(start: string, end: string): string {
  const a = toDate(start);
  const b = toDate(end);
  if (!a) return '时间待定';
  const head = `${pad(a.getMonth() + 1)}/${pad(a.getDate())} ${pad(a.getHours())}:${pad(a.getMinutes())}`;
  if (!b) return head;
  const sameDay =
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  return sameDay
    ? `${head} – ${pad(b.getHours())}:${pad(b.getMinutes())}`
    : `${head} – ${pad(b.getMonth() + 1)}/${pad(b.getDate())} ${pad(b.getHours())}:${pad(b.getMinutes())}`;
}

function fmtClock(value: string): string {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function fmtPercent(value: number | null): string {
  if (value === null) return '—';
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

function numText(value: number | null, suffix = ''): string {
  return value === null ? '—' : `${value}${suffix}`;
}

/** 管理总览 `/overview`（全端响应式重构版） */
export function OverviewPage() {
  const classCode = useClassCode();
  const navigate = useNavigate();
  const { currentWorkspace, canManage, hasRole, platform } = useAuth();

  const isOfficer = platform || canManage || hasRole(['class_officer', 'class_admin']);
  const enabled = Boolean(classCode) && isOfficer;

  const overviewQuery = useQuery({
    queryKey: queryKeys.overview(classCode),
    queryFn: () =>
      api.get<unknown>('/overview', { query: { classCode: classCode ?? undefined } }),
    enabled,
    staleTime: 30_000,
    retry: (failureCount, error) => {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
      return failureCount < 1;
    },
  });

  const view = overviewQuery.data ? normalizeOverview(overviewQuery.data) : null;
  const forbidden =
    !isOfficer || (overviewQuery.error instanceof ApiError && overviewQuery.error.status === 403);

  const header = (
    <PageHeader
      title="班务总览"
      description={
        currentWorkspace
          ? `${currentWorkspace.name} · 今日考勤、风险线索与待审速览`
          : '还没有选择班级工作区'
      }
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            leftIcon={
              <RefreshCw className={cn('size-3.5', overviewQuery.isFetching && 'animate-cp-spin')} />
            }
            onClick={() => void overviewQuery.refetch()}
            disabled={!enabled}
          >
            刷新
          </Button>
          <Link to="/archive" className={buttonClass({ variant: 'outline', size: 'sm' })}>
            <Archive className="size-3.5" aria-hidden />
            考勤归档
          </Link>
          <Link to="/checkin" className={buttonClass({ variant: 'primary', size: 'sm' })}>
            去签到管理
          </Link>
        </>
      }
    />
  );

  if (forbidden) {
    return (
      <PageContainer>
        {header}
        <Card>
          <EmptyState
            icon={<Lock className="size-5" />}
            title="仅班委可见"
            description="班务总览会展示全班的签到、风险与待审情况，只有班委及以上的同学能看。你可以在「签到」页查看自己的出勤。"
            action={
              <Link to="/checkin" className={buttonClass({ variant: 'outline', size: 'md' })}>
                去我的签到
              </Link>
            }
          />
        </Card>
      </PageContainer>
    );
  }

  if (!classCode) {
    return (
      <PageContainer>
        {header}
        <Card>
          <EmptyState
            icon={<CalendarDays className="size-5" />}
            title="还没有选择班级"
            description="在右上角切换到一个班级工作区后，这里会显示该班的班务总览。"
          />
        </Card>
      </PageContainer>
    );
  }

  const pending = view?.pendingReview ?? 0;

  return (
    <PageContainer maxWidth="wide">
      {header}

      {pending > 0 ? (
        <InlineNotice
          tone="warning"
          title={
            <span className="inline-flex items-center gap-1.5">
              <AlertTriangle className="size-4 text-warning" aria-hidden />有 {pending} 条打卡待你审批
            </span>
          }
          action={
            <Link to="/checkin" className={buttonClass({ variant: 'outline', size: 'sm' })}>
              立即去处理
              <ChevronRight className="size-3.5" aria-hidden />
            </Link>
          }
        >
          待审记录暂不计入出勤统计，请前往签到活动考勤表尽快通过或驳回。
        </InlineNotice>
      ) : null}

      {overviewQuery.isLoading ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Card key={i} padding="sm" className="h-[80px]">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="mt-2 h-6 w-14" />
              </Card>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {Array.from({ length: 2 }).map((_, i) => (
              <Card key={i}>
                <Skeleton className="h-4 w-24" />
                <div className="mt-3 space-y-2">
                  {Array.from({ length: 4 }).map((__, j) => (
                    <Skeleton key={j} className="h-10 w-full" />
                  ))}
                </div>
              </Card>
            ))}
          </div>
        </>
      ) : overviewQuery.isError ? (
        <Card className="flex flex-col items-center gap-2 py-10 text-center">
          <ShieldAlert className="size-5 text-danger" aria-hidden />
          <p className="text-[13px] font-medium text-fg">总览加载失败</p>
          <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(overviewQuery.error)}</p>
          <Button variant="outline" size="sm" className="mt-1" onClick={() => void overviewQuery.refetch()}>
            重试
          </Button>
        </Card>
      ) : view ? (
        <>
          <MetricStrip
            columns={4}
            items={[
              {
                key: 'activities',
                label: '活动总数 / 进行中',
                value: `${numText(view.activitiesTotal)} / ${numText(view.activitiesActive)}`,
                tone: 'brand',
                hint: '开放打卡活动',
              },
              {
                key: 'todayRecords',
                label: '今日新增签到',
                value: numText(view.todayRecords, ' 条'),
                tone: 'success',
                hint: '实时累计',
              },
              {
                key: 'todayRisks',
                label: '今日风险线索',
                value: numText(view.todayRisks, ' 条'),
                tone: view.todayRisks && view.todayRisks > 0 ? 'danger' : 'success',
                hint: view.todayRisks && view.todayRisks > 0 ? '手机共用/围栏外等' : '今日无异常',
              },
              {
                key: 'pending',
                label: '待审批打卡',
                value: numText(view.pendingReview, ' 条'),
                tone: pending > 0 ? 'warning' : 'success',
                hint: pending > 0 ? '点击前往审批' : '全部已处理',
                onClick: pending > 0 ? () => void navigate({ to: '/checkin' }) : undefined,
              },
            ]}
          />

          <Card padding="sm" className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-success-soft text-success">
                <TrendingUp className="size-5" aria-hidden />
              </span>
              <div>
                <p className="text-[12px] text-fg-muted">整体出勤率</p>
                <p className="text-[22px] font-semibold leading-tight tabular-nums text-fg">
                  {fmtPercent(view.attendancePercent)}
                </p>
              </div>
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <Progress
                value={view.attendancePercent ?? 0}
                size="md"
                tone={
                  (view.attendancePercent ?? 0) >= 80
                    ? 'success'
                    : (view.attendancePercent ?? 0) >= 60
                      ? 'warning'
                      : 'danger'
                }
              />
              <p className="text-[12px] text-fg-subtle">
                {view.checkedTotal !== null && view.dueTotal !== null
                  ? `已到 ${view.checkedTotal} / 应到 ${view.dueTotal} 人次（按已审批记录统计）`
                  : '按人次统计（已签到场次 / 应到场次）'}
              </p>
            </div>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <SectionBlock
              title="最近活动"
              description="点击进入查看考勤花名册、大屏二维码与无感在场证据"
              actions={
                <Link to="/checkin" className="text-[12px] font-medium text-brand hover:underline">
                  查看全部
                </Link>
              }
              padded={false}
            >
              <div className="p-2">
                {!view.hasRecentActivities ? (
                  <p className="px-2 py-6 text-center text-[12px] text-fg-subtle">
                    后端暂未提供最近活动
                  </p>
                ) : view.recentActivities.length === 0 ? (
                  <EmptyState
                    size="sm"
                    icon={<CalendarDays className="size-4" />}
                    title="还没有活动"
                    description="新建一个签到活动后，这里会显示它的签到进度。"
                  />
                ) : (
                  <ul className="divide-y divide-border">
                    {view.recentActivities.map((activity) => {
                      const pct =
                        activity.arrived !== null && activity.total !== null && activity.total > 0
                          ? Math.min(100, Math.round((activity.arrived / activity.total) * 100))
                          : null;
                      return (
                        <li key={activity.id}>
                          <Link
                            to="/checkin/$activityId"
                            params={{ activityId: activity.id }}
                            className="flex min-h-11 items-center gap-3 rounded-[8px] px-2.5 py-2.5 transition-colors hover:bg-surface-hover"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[13.5px] font-medium text-fg">
                                {activity.title}
                              </p>
                              <p className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-fg-subtle">
                                <span className="tabular-nums">
                                  {fmtRange(activity.startAt, activity.endAt)}
                                </span>
                                <span aria-hidden>·</span>
                                <span>{ACTIVITY_STATUS_LABEL[activity.status] ?? activity.status}</span>
                              </p>
                              {pct !== null ? (
                                <div className="mt-1.5 flex items-center gap-2">
                                  <Progress
                                    value={pct}
                                    size="sm"
                                    tone={pct >= 80 ? 'success' : pct >= 50 ? 'warning' : 'danger'}
                                    className="flex-1"
                                  />
                                  <span className="shrink-0 text-[11px] tabular-nums text-fg-subtle">
                                    {activity.arrived}/{activity.total}
                                  </span>
                                </div>
                              ) : null}
                            </div>
                            {activity.pending && activity.pending > 0 ? (
                              <Badge tone="warning">待审 {activity.pending}</Badge>
                            ) : null}
                            <ChevronRight className="size-4 shrink-0 text-fg-subtle" aria-hidden />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </SectionBlock>

            <SectionBlock
              title="最近风险线索"
              description="手机共用、围栏外打卡或位移异常等自动风控提醒"
              badge={
                view.recentRisks.length > 0 ? (
                  <Badge tone="danger">{view.recentRisks.length} 条</Badge>
                ) : undefined
              }
              padded={false}
            >
              <div className="p-2">
                {!view.hasRecentRisks ? (
                  <p className="px-2 py-6 text-center text-[12px] text-fg-subtle">
                    后端暂未提供风险线索
                  </p>
                ) : view.recentRisks.length === 0 ? (
                  <EmptyState
                    size="sm"
                    icon={<ShieldAlert className="size-4" />}
                    title="没有风险线索"
                    description="近期的打卡没有发现手机共用、围栏外或位移异常。"
                  />
                ) : (
                  <ul className="divide-y divide-border">
                    {view.recentRisks.map((risk) => (
                      <li key={risk.id} className="flex min-h-11 items-center gap-3 px-2.5 py-2.5">
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
                          <ShieldAlert className="size-3.5" aria-hidden />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium text-fg">
                            {risk.personName || risk.personSno || '未知人员'}
                          </p>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-fg-subtle">
                            {risk.personSno || '—'}
                          </p>
                        </div>
                        <Badge tone="warning">{risk.kindLabel}</Badge>
                        <span className="shrink-0 text-[11px] tabular-nums text-fg-subtle">
                          {fmtClock(risk.at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </SectionBlock>
          </div>

          <OverviewDigestSection classCode={classCode} />

          <p className="px-1 text-[11.5px] text-fg-subtle">
            出勤率口径：已签到场次 / 应到场次（按人 × 活动计，仅统计已审批）。
            {view.recentActivities[0]
              ? ` 最新活动：${fmtDateTime(view.recentActivities[0].startAt)}`
              : ''}
          </p>
        </>
      ) : null}
    </PageContainer>
  );
}
