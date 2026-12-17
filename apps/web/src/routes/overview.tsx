import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  Activity,
  AlertTriangle,
  CalendarDays,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  Lock,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import { StatCard } from '@/components/StatCard';
import { Badge } from '@/components/ui/badge';
import { Button, buttonClass } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { queryKeys } from '@/lib/query';

/* -------------------------------------------------------------------------- */
/* 契约（docs/11-签到补齐第二轮.md · A8）                                      */
/*                                                                            */
/* GET /api/overview?classCode=  权限 class_officer                            */
/*   { activitiesTotal, activitiesActive, todayRecords, todayRisks,            */
/*     pendingReview, attendanceRate, dueTotal, checkedTotal,                  */
/*     recentActivities[5], recentRisks[5] }                                   */
/*                                                                            */
/* 后端在并行开发，字段可能逐版补齐，因此这里**全部按可选处理**：               */
/*  - 缺少的顶层数字 → 显示「—」，不显示 0（0 是有效值，不能拿来兜底）          */
/*  - 缺少的列表 → 不渲染该块（不是空态白屏）                                   */
/*  - `recentActivities` / `recentRisks` 的元素字段名允许有别名（见 normalize） */
/* -------------------------------------------------------------------------- */

const ACTIVITY_STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  open: '进行中',
  paused: '已暂停',
  closed: '已结束',
  cancelled: '已取消',
  archived: '已归档',
};

/** 风险类型中文兜底（后端 A7 已给 kindLabel 时优先用后端的） */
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
  /** 到场人数（present + late）；后端没给就是 null */
  arrived: number | null;
  /** 应到人数 */
  total: number | null;
  /** 待审条数 */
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
  /** 0–100 的百分数；算不出来就是 null */
  attendancePercent: number | null;
  dueTotal: number | null;
  checkedTotal: number | null;
  recentActivities: OverviewActivityRow[];
  recentRisks: OverviewRiskRow[];
  /** 后端是否给了 recentActivities 这个键（用来区分「没给」和「空了」） */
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
  // 当前后端 recentActivities 返回的是 checkinCount / totalMembers（与活动列表同口径：
  // 仅 approved 的 present/late/early），不会给 arrived/total；缺了别名会让进度条永远不渲染。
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

  // 口径：优先用 checkedTotal / dueTotal 现算；没有再退回 attendanceRate。
  // attendanceRate 可能是 0–1 的小数，也可能是 0–100 的百分数，用 ≤1 判断。
  let attendancePercent: number | null = null;
  if (dueTotal !== null && dueTotal > 0 && checkedTotal !== null) {
    attendancePercent = Math.min(100, Math.max(0, (checkedTotal / dueTotal) * 100));
  } else if (rate !== null) {
    attendancePercent = rate <= 1 ? rate * 100 : rate;
    attendancePercent = Math.min(100, Math.max(0, attendancePercent));
  }

  const hasRecentActivities = Array.isArray(data.recentActivities);
  const hasRecentRisks = Array.isArray(data.recentRisks);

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
    hasRecentActivities,
    hasRecentRisks,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

function toDate(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** `12/01 19:00` */
function fmtDateTime(value: string): string {
  const date = toDate(value);
  if (!date) return '时间待定';
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `19:00 – 21:00`（同一天）；跨天两端都带日期 */
function fmtRange(start: string, end: string): string {
  const a = toDate(start);
  const b = toDate(end);
  if (!a) return '时间待定';
  const head = `${pad(a.getMonth() + 1)}/${pad(a.getDate())} ${pad(a.getHours())}:${pad(a.getMinutes())}`;
  if (!b) return head;
  const sameDay =
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  return sameDay
    ? `${head} – ${pad(b.getHours())}:${pad(b.getMinutes())}`
    : `${head} – ${pad(b.getMonth() + 1)}/${pad(b.getDate())} ${pad(b.getHours())}:${pad(b.getMinutes())}`;
}

/** `HH:mm:ss`（风险时间，同一天内很常用） */
function fmtClock(value: string): string {
  const date = toDate(value);
  if (!date) return '—';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 百分比文案：整数不带小数点，带小数保留 1 位 */
function fmtPercent(value: number | null): string {
  if (value === null) return '—';
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

function numText(value: number | null, suffix = ''): string {
  return value === null ? '—' : `${value}${suffix}`;
}

/* -------------------------------------------------------------------------- */
/* 页面                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 管理总览 `/overview`
 * ---------------------------------------------------------------
 * 一块屏回答三个问题：**现在有多少事在跑 / 今天签到与风险怎么样 / 有没有等我审的**。
 *  - 顶部 6 张指标卡（含出勤率进度条）
 *  - 待审 > 0 时置顶一条醒目提示，点进 `/checkin` 处理
 *  - 下方两栏：最近活动（点进详情）/ 最近风险
 *  - 非班委直接空态「仅班委可见」，不请求接口
 */
export function OverviewPage() {
  const classCode = useClassCode();
  const navigate = useNavigate();
  const { currentWorkspace, canManage, hasRole, platform } = useAuth();

  // 后端 A8 的权限是 class_officer；平台管理员/班长同样放行
  const isOfficer = platform || canManage || hasRole(['class_officer', 'class_admin']);
  const enabled = Boolean(classCode) && isOfficer;

  const overviewQuery = useQuery({
    queryKey: queryKeys.overview(classCode),
    queryFn: () => api.get<unknown>('/overview', { query: { classCode: classCode ?? undefined } }),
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
      title="管理总览"
      description={
        currentWorkspace
          ? `${currentWorkspace.name} · 今日考勤、风险与待审速览`
          : '还没有选择班级工作区'
      }
      actions={
        <>
          <Button
            variant="outline"
            size="md"
            leftIcon={<RefreshCw className={cn('size-4', overviewQuery.isFetching && 'animate-cp-spin')} />}
            onClick={() => void overviewQuery.refetch()}
            disabled={!enabled}
          >
            刷新
          </Button>
          {/*
            用 buttonClass 而不是手抄样式：手抄版少了 primary 的阴影、
            active 态和 focus-visible 焦点环 —— 键盘 Tab 过来没有任何视觉反馈。
          */}
          <Link to="/checkin" className={buttonClass({ variant: 'primary', size: 'md' })}>
            去签到
          </Link>
        </>
      }
    />
  );

  /* ---- 非班委：直接空态，不请求接口 ---- */
  if (forbidden) {
    return (
      <div className="space-y-4">
        {header}
        <Card>
          <EmptyState
            icon={<Lock className="size-5" />}
            title="仅班委可见"
            description="管理总览会展示全班的签到、风险与待审情况，只有班委及以上的同学能看。你可以在「签到」页查看自己的出勤。"
            action={
              <Link
                to="/checkin"
                // min-h-11 保留：这是空状态里的主行动点，手机上要 44px 才好点。
                // 其余（边框/底色/焦点环/active）交给 outline 变体。
                className={buttonClass({ variant: 'outline', size: 'md', className: 'min-h-11' })}
              >
                去我的签到
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  if (!classCode) {
    return (
      <div className="space-y-4">
        {header}
        <Card>
          <EmptyState
            icon={<CalendarDays className="size-5" />}
            title="还没有选择班级"
            description="在右上角切换到一个班级工作区后，这里会显示该班的管理总览。"
          />
        </Card>
      </div>
    );
  }

  const pending = view?.pendingReview ?? 0;

  return (
    <div className="space-y-4">
      {header}

      {/* ---- 待审提示条：有就置顶，直接可点 ---- */}
      {pending > 0 ? (
        <Link
          to="/checkin"
          className="flex min-h-[52px] items-center gap-3 rounded-card border border-warning/40 bg-warning-soft px-4 py-3 transition-colors hover:border-warning/60"
          aria-label={`有 ${pending} 条打卡待审，去签到页处理`}
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-warning/15 text-warning">
            <AlertTriangle className="size-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-semibold text-fg">有 {pending} 条打卡待你审批</span>
            <span className="mt-0.5 block text-[12px] text-fg-muted">
              待审记录不计入出勤，请在签到页的考勤表里通过或驳回。
            </span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-fg-muted" aria-hidden />
        </Link>
      ) : null}

      {/* ---- 加载中 ---- */}
      {overviewQuery.isLoading ? (
        <>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3 xl:grid-cols-6">
            {Array.from({ length: 6 }).map((_, i) => (
              <Card key={i} padding="sm" className="h-[74px]">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="mt-2 h-5 w-12" />
              </Card>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <Skeleton className="h-4 w-24" />
              <div className="mt-3 space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            </Card>
            <Card>
              <Skeleton className="h-4 w-24" />
              <div className="mt-3 space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            </Card>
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
          {/* ---- 指标卡：6 张 ---- */}
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3 xl:grid-cols-6">
            <StatCard
              label="活动总数"
              value={numText(view.activitiesTotal)}
              unit={view.activitiesTotal === null ? undefined : '个'}
              tone="brand"
              icon={<CalendarDays className="size-4" />}
              hint={view.activitiesActive === null ? undefined : `进行中 ${view.activitiesActive} 个`}
            />
            <StatCard
              label="进行中"
              value={numText(view.activitiesActive)}
              unit={view.activitiesActive === null ? undefined : '个'}
              tone="accent"
              icon={<Activity className="size-4" />}
              hint="开放打卡的活动"
            />
            <StatCard
              label="今日签到"
              value={numText(view.todayRecords)}
              unit={view.todayRecords === null ? undefined : '条'}
              tone="success"
              icon={<ClipboardCheck className="size-4" />}
              hint="今日新增打卡记录"
            />
            <StatCard
              label="今日风险"
              value={numText(view.todayRisks)}
              unit={view.todayRisks === null ? undefined : '条'}
              tone={view.todayRisks && view.todayRisks > 0 ? 'danger' : 'success'}
              icon={<ShieldAlert className="size-4" />}
              hint={view.todayRisks && view.todayRisks > 0 ? '手机共用 / 围栏外等' : '今日无风险线索'}
            />
            <StatCard
              label="待审"
              value={numText(view.pendingReview)}
              unit={view.pendingReview === null ? undefined : '条'}
              tone={pending > 0 ? 'warning' : 'success'}
              icon={<ClipboardList className="size-4" />}
              hint={pending > 0 ? '点此去处理' : '没有待审记录'}
              onClick={pending > 0 ? () => void navigate({ to: '/checkin' }) : undefined}
            />

            {/* 出勤率：带进度条，所以单独排一张卡 */}
            <Card padding="sm" className="flex items-start gap-3">
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-success-soft text-success">
                <TrendingUp className="size-4" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12px] text-fg-muted">出勤率</p>
                <p className="mt-0.5 flex items-baseline gap-1">
                  <span className="text-[22px] font-semibold leading-tight tabular-nums text-fg">
                    {fmtPercent(view.attendancePercent)}
                  </span>
                </p>
                <Progress
                  className="mt-1.5"
                  value={view.attendancePercent ?? 0}
                  size="sm"
                  tone={(view.attendancePercent ?? 0) >= 80 ? 'success' : (view.attendancePercent ?? 0) >= 60 ? 'warning' : 'danger'}
                />
                <p className="mt-1 truncate text-[11px] text-fg-subtle">
                  {view.checkedTotal !== null && view.dueTotal !== null
                    ? `已到 ${view.checkedTotal} / 应到 ${view.dueTotal} 人次`
                    : '按人次统计（已签到场次 / 应到场次）'}
                </p>
              </div>
            </Card>
          </div>

          {/* ---- 两栏：最近活动 / 最近风险 ---- */}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card padding="none">
              <CardHeader className="mb-0 px-4 pt-4">
                <div>
                  <CardTitle className="text-[15px]">最近活动</CardTitle>
                  <p className="mt-0.5 text-[12px] text-fg-muted">点进活动可看明细与考勤表</p>
                </div>
                <Link to="/checkin" className="text-[12px] font-medium text-brand hover:underline">
                  全部
                </Link>
              </CardHeader>
              <CardContent className="px-2 pb-2 pt-3">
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
                            className="flex min-h-11 items-center gap-3 rounded-[8px] px-2 py-2.5 transition-colors hover:bg-surface-hover"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-[13px] font-medium text-fg">{activity.title}</p>
                              <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-fg-subtle">
                                <span className="tabular-nums">{fmtRange(activity.startAt, activity.endAt)}</span>
                                <span aria-hidden>·</span>
                                <span>{ACTIVITY_STATUS_LABEL[activity.status] ?? activity.status}</span>
                              </p>
                              {pct !== null ? (
                                <div className="mt-1.5 flex items-center gap-2">
                                  <Progress value={pct} size="sm" tone={pct >= 80 ? 'success' : pct >= 50 ? 'warning' : 'danger'} className="flex-1" />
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
              </CardContent>
            </Card>

            <Card padding="none">
              <CardHeader className="mb-0 px-4 pt-4">
                <div>
                  <CardTitle className="text-[15px]">最近风险</CardTitle>
                  <p className="mt-0.5 text-[12px] text-fg-muted">手机共用 / 围栏外 / 位移异常等线索</p>
                </div>
                {view.recentRisks.length > 0 ? <Badge tone="danger">{view.recentRisks.length} 条</Badge> : null}
              </CardHeader>
              <CardContent className="px-2 pb-2 pt-3">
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
                      <li key={risk.id} className="flex min-h-11 items-center gap-3 px-2 py-2.5">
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
              </CardContent>
            </Card>
          </div>

          <p className="text-[11px] text-fg-subtle">
            出勤率口径：已签到场次 / 应到场次（按人 × 活动计，仅统计已审批）。数据随签到与审批动作刷新。
            {view.recentActivities[0] ? ` 最新活动：${fmtDateTime(view.recentActivities[0].startAt)}` : ''}
          </p>
        </>
      ) : null}
    </div>
  );
}
