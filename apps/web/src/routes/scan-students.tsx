import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  ArrowLeft,
  CircleAlert,
  Keyboard,
  MapPin,
  RefreshCw,
  ScanLine,
  UserRoundCheck,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { CameraScanner } from '@/features/checkin/CameraScanner';
import type { CameraFailure } from '@/features/checkin/CameraScanner';
import { checkinApi } from '@/features/checkin/api';
import { locate } from '@/features/checkin/geo';
import type { GeoFailure, GeoPoint } from '@/features/checkin/geo';
import { checkinKeys } from '@/features/checkin/keys';
import { formatTimeOfDay } from '@/features/checkin/meta';
import { parseQrPayload } from '@/features/checkin/qr';
import { reverseCodeApi, reverseErrorCopy } from '@/features/checkin/reverseCode';
import type { CheckinDirection } from '@/features/checkin/types';

/**
 * 班委端「扫学生码」——拿手机绕场一周，挨个扫学生出示的「我的签到码」。
 *
 * 连续扫码是本页的核心：
 *  - **相机全程不断流**：`CameraScanner` 的 `active` 只在摄像头故障时才置 false，
 *    提交、toast、列表更新都不碰它，所以扫完一个人立刻能扫下一个；
 *  - **令牌去重 + 串行队列**：同一张码 zxing 每秒会回调很多次，靠「同一 token 3.5 秒
 *    冷却」压掉重复；不同码进队列串行提交，网络慢时也不会并发打爆接口、不会乱序；
 *  - **后端幂等**：重复扫到同一人返回 `duplicated: true`，按「已签到过」提示，不算失败。
 */

/** 同一个 token 的最短重复提交间隔：够学生抬手离开，也够班委回头补扫 */
const TOKEN_COOLDOWN_MS = 3_500;
/** 队列上限：网络卡住时宁可丢弃识别结果，也不要堆出几十个提交 */
const QUEUE_LIMIT = 8;
/** 签到成功后合并刷新（连续扫码时每扫一个就刷一次明细会打爆接口） */
const REFRESH_DEBOUNCE_MS = 1_500;

interface QueueItem {
  token: string;
  activityId: string;
  direction: CheckinDirection;
}

interface ScannedRecord {
  /** `学号|方向`：同一人签到/签退各占一行 */
  key: string;
  sno: string;
  name: string;
  statusLabel: string;
  direction: CheckinDirection;
  checkedAt: string;
  duplicated: boolean;
}

/**
 * 从 `?activityId=` 读预选活动。
 *
 * `<Link search={{ activityId }}>` 会按 JSON 序列化字符串，实际 URL 是
 * `?activityId=%22162%22`（带引号）。不还原的话预选匹配不上，
 * 班委从「反向扫码」点进来看到的是「请选择活动」，还得再选一次。
 */
function readPresetActivityId(): string {
  if (typeof window === 'undefined') return '';
  const raw = new URLSearchParams(window.location.search).get('activityId');
  if (!raw) return '';
  const trimmed = raw.trim();
  // 去掉 JSON 序列化留下的双引号
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return typeof parsed === 'string' ? parsed : '';
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function vibrate() {
  try {
    navigator.vibrate?.(24);
  } catch {
    /* 桌面/不支持震动的浏览器忽略 */
  }
}

const DIRECTION_OPTIONS: { value: CheckinDirection; label: string; hint: string }[] = [
  { value: 'in', label: '签到', hint: '扫到就记为已签到' },
  { value: 'out', label: '签退', hint: '扫到就记为已签退' },
];

/** 受保护路由：扫学生码 `/scan-students`（班委） */
export function ScanStudentsPage() {
  const classCode = useClassCode();
  const { hasRole } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();

  const isOfficer = hasRole(['class_officer', 'class_admin']);

  const [activityId, setActivityId] = useState(() => readPresetActivityId());
  const [direction, setDirection] = useState<CheckinDirection>('in');
  const [point, setPoint] = useState<GeoPoint | null>(null);
  const [geoFailure, setGeoFailure] = useState<GeoFailure | null>(null);
  const [locating, setLocating] = useState(false);
  const [cameraFailure, setCameraFailure] = useState<CameraFailure | null>(null);
  const [cameraKey, setCameraKey] = useState(0);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualToken, setManualToken] = useState('');
  const [records, setRecords] = useState<ScannedRecord[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);

  /* ---------------------------------------------------------------- 活动列表 */

  const activitiesQuery = useQuery({
    queryKey: checkinKeys.list(classCode, 'open'),
    queryFn: () => checkinApi.listActivities({ classCode: classCode ?? undefined, status: 'open' }),
    enabled: Boolean(classCode),
    staleTime: 15_000,
  });

  /** 只留「进行中 + 开了签到」的活动（服务端已过滤，这里再兜一层防脏数据） */
  const activities = useMemo(
    () =>
      (activitiesQuery.data?.items ?? []).filter(
        (item) => item.status === 'open' && item.checkinEnabled,
      ),
    [activitiesQuery.data],
  );

  // 预选：URL 带进来的优先，其次列表第一个（班委进页面就能直接扫）。
  // 预选的活动若已不在「进行中」（包括扫到一半被暂停/关闭、刷新后掉出列表），
  // 必须回落，否则相机会继续把码提交给一个已经关闭的活动。
  // 列表为空时同样要清掉旧 id，不能拿着 URL 里的旧值继续扫。
  useEffect(() => {
    if (!activitiesQuery.isSuccess) return;
    if (activities.length === 0) {
      if (activityId) setActivityId('');
      return;
    }
    if (!activityId) {
      setActivityId(activities[0].id);
      return;
    }
    if (activities.some((item) => item.id === activityId)) return;
    toast.info('该活动已不在进行中', '已切换到当前进行中的活动');
    setActivityId(activities[0].id);
  }, [activitiesQuery.isSuccess, activities, activityId, toast]);

  const activity = activities.find((item) => item.id === activityId) ?? null;

  /* ------------------------------------------------------------------ 定位 */

  const refreshGeo = useCallback(async () => {
    setLocating(true);
    const result = await locate();
    setLocating(false);
    if (result.ok) {
      setPoint(result.point);
      setGeoFailure(null);
    } else {
      setPoint(null);
      setGeoFailure(result.failure);
    }
  }, []);

  // 进页面取一次，之后整轮扫场复用（不必每个人扫一次都去点 GPS）
  useEffect(() => {
    void refreshGeo();
  }, [refreshGeo]);

  /* -------------------------------------------------------------- 提交队列 */

  const activityIdRef = useRef(activityId);
  activityIdRef.current = activityId;
  const directionRef = useRef(direction);
  directionRef.current = direction;
  const pointRef = useRef(point);
  pointRef.current = point;

  const queueRef = useRef<QueueItem[]>([]);
  const drainingRef = useRef(false);
  /** token → 最近一次提交时间（去重冷却） */
  const seenRef = useRef(new Map<string, number>());

  // 切换活动后「本次已代签」与上次错误都属于旧活动，不能混在新活动下面
  useEffect(() => {
    setRecords([]);
    setLastError(null);
    seenRef.current.clear();
  }, [activityId]);

  const scanMutation = useMutation({
    mutationFn: (item: QueueItem) =>
      reverseCodeApi.scan(item.activityId, {
        userToken: item.token,
        direction: item.direction,
        ...(pointRef.current
          ? {
              lat: pointRef.current.lat,
              lng: pointRef.current.lng,
              accuracy: pointRef.current.accuracy,
            }
          : {}),
      }),
  });
  const scanRef = useRef(scanMutation.mutateAsync);
  scanRef.current = scanMutation.mutateAsync;

  /* 明细/列表的合并刷新：连扫时不至于每个人都触发一次全量重拉 */
  const flushTimerRef = useRef<number | null>(null);
  const dirtyIdsRef = useRef(new Set<string>());

  const scheduleRefresh = useCallback(
    (id: string) => {
      dirtyIdsRef.current.add(id);
      if (flushTimerRef.current) return;
      flushTimerRef.current = window.setTimeout(() => {
        flushTimerRef.current = null;
        const ids = Array.from(dirtyIdsRef.current);
        dirtyIdsRef.current.clear();
        for (const target of ids) {
          void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(target), exact: true });
          void queryClient.invalidateQueries({ queryKey: checkinKeys.attendance(target) });
        }
        void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      }, REFRESH_DEBOUNCE_MS);
    },
    [queryClient],
  );

  useEffect(
    () => () => {
      if (flushTimerRef.current) window.clearTimeout(flushTimerRef.current);
    },
    [],
  );

  const handleOne = useCallback(
    async (item: QueueItem) => {
      try {
        const result = await scanRef.current(item);
        const action = item.direction === 'out' ? '签退' : '签到';
        const key = `${result.personSno}|${item.direction}`;

        // 提交期间可能已经切了活动：旧活动的结果只刷新缓存，不写进当前列表
        if (activityIdRef.current === item.activityId) {
          setRecords((prev) => {
            const rest = prev.filter((row) => row.key !== key);
            const row: ScannedRecord = {
              key,
              sno: result.personSno,
              name: result.displayName,
              statusLabel: result.statusLabel,
              direction: item.direction,
              checkedAt: result.checkedAt,
              duplicated: result.duplicated,
            };
            return [row, ...rest].slice(0, 80);
          });
          setLastError(null);
        }
        if (result.duplicated) {
          toast.info(`${result.displayName} 已${action}过`, `${result.statusLabel} · ${formatTimeOfDay(result.checkedAt)}`);
        } else {
          toast.success(`${result.displayName} 已${action}`, `${result.statusLabel} · ${formatTimeOfDay(result.checkedAt)}`);
        }
        vibrate();
        scheduleRefresh(item.activityId);
      } catch (error) {
        const copy = reverseErrorCopy(error);
        if (activityIdRef.current === item.activityId) setLastError(copy.title);
        toast.error(copy.title, copy.description);
      }
    },
    [scheduleRefresh, toast],
  );

  /** 串行消费队列：一次只有一个在提交，摄像头那边继续往里塞 */
  const drain = useCallback(async () => {
    if (drainingRef.current) return;
    drainingRef.current = true;
    setPendingCount(queueRef.current.length);
    try {
      for (;;) {
        const item = queueRef.current.shift();
        setPendingCount(queueRef.current.length);
        if (!item) break;
        await handleOne(item);
      }
    } finally {
      drainingRef.current = false;
      setPendingCount(0);
    }
  }, [handleOne]);

  const enqueue = useCallback(
    (item: QueueItem) => {
      if (queueRef.current.length >= QUEUE_LIMIT) return;
      queueRef.current.push(item);
      setPendingCount(queueRef.current.length);
      void drain();
    },
    [drain],
  );

  /* -------------------------------------------------------------- 扫码入口 */

  const handleDetect = useCallback(
    (text: string) => {
      const parsed = parseQrPayload(text);
      const token = parsed.token;
      if (!token) return;

      const targetId = activityIdRef.current || parsed.activityId || '';
      if (!targetId) {
        toast.warning('请先选择一个进行中的活动');
        return;
      }

      const now = Date.now();
      const last = seenRef.current.get(token);
      // 同一张码每秒会回很多次：冷却期内直接丢掉，不重复提交
      if (last && now - last < TOKEN_COOLDOWN_MS) return;
      if (seenRef.current.size > 80) seenRef.current.clear();
      seenRef.current.set(token, now);

      enqueue({ token, activityId: targetId, direction: directionRef.current });
    },
    [enqueue, toast],
  );

  const submitManual = useCallback(() => {
    const raw = manualToken.trim();
    if (!raw) {
      toast.error('请先粘贴学生码文本');
      return;
    }
    const parsed = parseQrPayload(raw);
    const token = parsed.token ?? raw;
    const targetId = activityIdRef.current || parsed.activityId || '';
    if (!targetId) {
      toast.error('请先选择活动');
      return;
    }
    seenRef.current.set(token, Date.now());
    enqueue({ token, activityId: targetId, direction: directionRef.current });
    setManualToken('');
  }, [enqueue, manualToken, toast]);

  /* ---------------------------------------------------------------- 渲染 */

  // 只有当前选中的活动确实还在「进行中」列表里时才开相机
  const cameraActive = Boolean(activity) && !cameraFailure;
  const directionHint =
    DIRECTION_OPTIONS.find((item) => item.value === direction)?.hint ?? '';

  return (
    <div className="space-y-4">
      <PageHeader
        title="扫学生码"
        breadcrumb={
          <Link to="/checkin" className="inline-flex items-center gap-1 hover:text-fg">
            <ArrowLeft className="size-3.5" aria-hidden />
            返回签到
          </Link>
        }
        description="对着学生手机上的「我的签到码」扫一下即可代登记；扫完一个接着扫下一个，相机不会停。"
        actions={
          <Button
            variant="outline"
            className="h-11 sm:h-9"
            leftIcon={<RefreshCw className="size-4" />}
            loading={activitiesQuery.isFetching}
            onClick={() => void activitiesQuery.refetch()}
          >
            刷新活动
          </Button>
        }
      />

      {!isOfficer ? (
        <div className="flex items-start gap-2 rounded-card border border-warning/40 bg-warning-soft px-3 py-2.5">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <p className="text-[12px] leading-relaxed text-fg">
            扫学生码代签需要班委权限；当前身份提交会被服务端拒绝。
          </p>
        </div>
      ) : null}

      {!classCode ? (
        <Card>
          <EmptyState
            title="还没有选择班级"
            description="在右上角切换到一个班级工作区后，才能为这个班的学生代签。"
          />
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1.15fr_1fr]">
          <div className="space-y-3">
            {/* ---------------------------- 活动 + 方向 ---------------------------- */}
            <Card padding="sm" className="space-y-3">
              <Field label="活动" htmlFor="scan-activity">
                {activitiesQuery.isLoading ? (
                  <Skeleton className="h-11 w-full rounded-[10px]" />
                ) : activities.length === 0 ? (
                  <p className="text-[12px] text-fg-muted">
                    没有「进行中」且开启签到的活动。请先发布活动，或把活动状态改回进行中。
                  </p>
                ) : (
                  <Select
                    id="scan-activity"
                    className="h-11"
                    value={activityId}
                    onChange={(event) => setActivityId(event.target.value)}
                    placeholder="请选择活动"
                    options={activities.map((item) => ({
                      value: item.id,
                      label: item.title,
                    }))}
                  />
                )}
              </Field>

              <div>
                <p className="mb-1.5 text-[13px] font-medium text-fg">登记方向</p>
                <div
                  role="group"
                  aria-label="登记方向"
                  className="grid grid-cols-2 gap-1 rounded-[10px] bg-surface-2 p-1"
                >
                  {DIRECTION_OPTIONS.map((option) => {
                    const active = direction === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setDirection(option.value)}
                        className={cn(
                          'min-h-[44px] rounded-[8px] text-[13px] font-medium transition-colors',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
                          active
                            ? 'bg-surface text-fg shadow-card'
                            : 'text-fg-muted hover:text-fg',
                        )}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-[11px] text-fg-subtle">{directionHint}</p>
              </div>

              {/* 定位：进页面取一次，整轮复用；失败不挡扫码（班委代签不受围栏约束） */}
              <div className="flex items-start gap-2 rounded-[8px] bg-surface-2 px-2.5 py-2">
                <MapPin className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                <div className="min-w-0 flex-1">
                  {point ? (
                    <p className="text-[11px] leading-relaxed text-fg-muted">
                      已获取位置（
                      {point.accuracy > 0 ? `精度约 ±${Math.round(point.accuracy)} 米` : '精度未知'}
                      ），整轮扫场均复用这次定位。
                    </p>
                  ) : geoFailure ? (
                    <p className="text-[11px] leading-relaxed text-fg-muted">
                      {geoFailure.title}：{geoFailure.message}（代签本身不强制定位，可继续扫）
                    </p>
                  ) : (
                    <p className="text-[11px] leading-relaxed text-fg-muted">
                      {locating ? '正在获取当前定位…' : '尚未获取定位'}
                    </p>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-[44px] shrink-0 text-[11px] sm:min-h-[32px]"
                  loading={locating}
                  onClick={() => void refreshGeo()}
                >
                  重新定位
                </Button>
              </div>
            </Card>

            {/* ------------------------------ 相机 ------------------------------ */}
            <Card padding="sm" className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
                  <ScanLine className="size-4 text-brand" aria-hidden />
                  连续扫码
                </p>
                <div className="flex items-center gap-1.5">
                  {pendingCount > 0 ? (
                    <Badge tone="warning" dot>
                      提交中 {pendingCount}
                    </Badge>
                  ) : null}
                  <Badge tone="success" dot>
                    已成功 {records.length}
                  </Badge>
                </div>
              </div>

              <CameraScanner
                key={cameraKey}
                active={cameraActive}
                onDetect={handleDetect}
                onFailure={(failure) => {
                  setCameraFailure(failure);
                  setManualOpen(true);
                }}
              />

              {cameraFailure ? (
                <div className="flex items-start gap-2 rounded-card border border-warning/40 bg-warning-soft px-3 py-2.5">
                  <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] leading-relaxed text-fg">{cameraFailure.message}</p>
                    <Button
                      variant="link"
                      size="sm"
                      className="mt-1 h-auto text-[12px]"
                      onClick={() => {
                        setCameraFailure(null);
                        setCameraKey((prev) => prev + 1);
                      }}
                    >
                      重试摄像头
                    </Button>
                  </div>
                </div>
              ) : !activityId ? (
                <p className="text-[12px] text-fg-subtle">选好活动后相机自动开启。</p>
              ) : (
                <p className="text-[11px] leading-relaxed text-fg-subtle">
                  扫到即提交，不用等提示；提交时相机不会停，直接对准下一个人的码。
                </p>
              )}

              {lastError ? (
                <p className="flex items-center gap-1.5 rounded-[8px] bg-danger-soft px-2.5 py-1.5 text-[11px] text-danger">
                  <CircleAlert className="size-3.5 shrink-0" aria-hidden />
                  {lastError}
                </p>
              ) : null}

              {/* 手动粘贴降级：相机不可用 / 码太糊时用；开着也不影响相机 */}
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-[44px] w-full justify-start text-[12px]"
                  leftIcon={<Keyboard className="size-3.5" />}
                  onClick={() => setManualOpen((prev) => !prev)}
                  aria-expanded={manualOpen}
                >
                  {manualOpen ? '收起手动输入' : '相机不可用？手动粘贴学生码'}
                </Button>

                {manualOpen ? (
                  <div className="mt-1 space-y-2 rounded-card border border-border bg-surface-2/60 p-3">
                    <Field label="学生码文本" hint="学生点「复制码文本给班委手输」后发给你的那串字符">
                      <Input
                        value={manualToken}
                        onChange={(event) => setManualToken(event.target.value)}
                        placeholder="粘贴学生码文本"
                        autoComplete="off"
                        spellCheck={false}
                        className="h-11 font-mono"
                      />
                    </Field>
                    <Button
                      block
                      size="lg"
                      className="min-h-[44px]"
                      leftIcon={<UserRoundCheck className="size-4" />}
                      loading={scanMutation.isPending}
                      onClick={submitManual}
                    >
                      提交并继续扫
                    </Button>
                  </div>
                ) : null}
              </div>
            </Card>
          </div>

          {/* ------------------------------ 已扫码 ------------------------------ */}
          <div className="space-y-3">
            <Card padding="none" className="overflow-hidden">
              <CardHeader className="mb-0 items-center border-b border-border px-4 py-3">
                <CardTitle className="flex items-center gap-1.5 text-[13px]">
                  <UserRoundCheck className="size-4 text-fg-subtle" aria-hidden />
                  本次已代签
                </CardTitle>
                <div className="flex items-center gap-1.5">
                  <Badge tone="brand">{records.length} 人</Badge>
                  {records.length > 0 ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-[44px] text-[12px] sm:min-h-[32px]"
                      onClick={() => setRecords([])}
                    >
                      清空
                    </Button>
                  ) : null}
                </div>
              </CardHeader>

              {records.length === 0 ? (
                <EmptyState
                  size="sm"
                  icon={<ScanLine className="size-4" />}
                  title="还没有扫到码"
                  description="扫到的同学会按时间倒序列在这里，姓名 + 时间 + 方式。"
                />
              ) : (
                <ul className="divide-y divide-border">
                  {records.map((row) => (
                    <li key={row.key} className="flex items-center gap-2.5 px-4 py-2.5">
                      <span
                        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-success-soft text-[12px] font-semibold text-success"
                        aria-hidden
                      >
                        {row.name.slice(0, 1)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium text-fg">{row.name}</p>
                        <p className="font-mono text-[11px] text-fg-subtle">{row.sno}</p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <Badge tone={row.statusLabel === '迟到' ? 'warning' : 'success'}>
                          {row.statusLabel}
                        </Badge>
                        <span className="text-[11px] text-fg-subtle">
                          学生码 · {formatTimeOfDay(row.checkedAt)}
                          {row.duplicated ? ' · 已签过' : ''}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <p className="rounded-[8px] bg-surface-2 px-3 py-2 text-[11px] leading-relaxed text-fg-subtle">
              {activity ? (
                <>
                  当前活动「{activity.title}」· 学生码 30 秒一换；重复扫同一个人不会重复计，
                  会提示「已签到过」。
                </>
              ) : (
                '学生码 30 秒一换，扫到过期码时让学生刷新「我的签到码」再扫。'
              )}
            </p>

            {activitiesQuery.isError ? (
              <Card className="flex flex-col items-center gap-2 py-6 text-center">
                <p className="text-[13px] font-medium text-fg">活动加载失败</p>
                <p className="max-w-sm text-[12px] text-fg-muted">
                  {errorMessage(activitiesQuery.error)}
                </p>
                <Button variant="outline" size="sm" onClick={() => void activitiesQuery.refetch()}>
                  重试
                </Button>
              </Card>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
