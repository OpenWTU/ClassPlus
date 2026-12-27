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
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  InlineNotice,
  Input,
  PageContainer,
  QuickPills,
  SectionBlock,
  Select,
  Skeleton,
  useToast,
} from '@/components/ui';
import { CameraScanner } from '@/features/checkin/CameraScanner';
import type { CameraFailure } from '@/features/checkin/CameraScanner';
import { checkinApi } from '@/features/checkin/api';
import { locate } from '@/features/checkin/geo';
import type { GeoFailure, GeoPoint } from '@/features/checkin/geo';
import { checkinKeys } from '@/features/checkin/keys';
import { formatTimeOfDay } from '@/features/checkin/meta';
import { parseQrPayload } from '@/features/checkin/qr';
import { emitScanFeedback } from '@/features/checkin/scanFeedback';
import { reverseCodeApi, reverseErrorCopy } from '@/features/checkin/reverseCode';
import type { CheckinDirection } from '@/features/checkin/types';
import { errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';

const TOKEN_COOLDOWN_MS = 3_500;
const QUEUE_LIMIT = 8;
const REFRESH_DEBOUNCE_MS = 1_500;

interface QueueItem {
  token: string;
  activityId: string;
  direction: CheckinDirection;
}

interface ScannedRecord {
  key: string;
  sno: string;
  name: string;
  statusLabel: string;
  direction: CheckinDirection;
  checkedAt: string;
  duplicated: boolean;
}

function readPresetActivityId(): string {
  if (typeof window === 'undefined') return '';
  const raw = new URLSearchParams(window.location.search).get('activityId');
  if (!raw) return '';
  const trimmed = raw.trim();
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

const DIRECTION_OPTIONS: { value: CheckinDirection; label: string; hint: string }[] = [
  { value: 'in', label: '签到', hint: '扫到即登记为已签到' },
  { value: 'out', label: '签退', hint: '扫到即登记为已签退' },
];

/** 受保护路由：扫学生码 `/scan-students`（全端响应式重构版） */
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

  const activitiesQuery = useQuery({
    queryKey: checkinKeys.list(classCode, 'open'),
    queryFn: () => checkinApi.listActivities({ classCode: classCode ?? undefined, status: 'open' }),
    enabled: Boolean(classCode),
    staleTime: 15_000,
  });

  const activities = useMemo(
    () =>
      (activitiesQuery.data?.items ?? []).filter(
        (item) => item.status === 'open' && item.checkinEnabled,
      ),
    [activitiesQuery.data],
  );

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

  useEffect(() => {
    void refreshGeo();
  }, [refreshGeo]);

  const activityIdRef = useRef(activityId);
  activityIdRef.current = activityId;
  const directionRef = useRef(direction);
  directionRef.current = direction;
  const pointRef = useRef(point);
  pointRef.current = point;

  const queueRef = useRef<QueueItem[]>([]);
  const drainingRef = useRef(false);
  const seenRef = useRef(new Map<string, number>());
  const lastWarnAtRef = useRef(0);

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
        const person = result.displayName || result.personSno || '同学';
        if (result.duplicated) {
          toast.info(
            `${result.displayName} 已${action}过`,
            `${result.statusLabel} · ${formatTimeOfDay(result.checkedAt)}`,
          );
          emitScanFeedback('info', `${person} 已${action}过`);
        } else {
          toast.success(
            `${result.displayName} 已${action}`,
            `${result.statusLabel} · ${formatTimeOfDay(result.checkedAt)}`,
          );
          emitScanFeedback('success', `${person} ${action}成功`);
        }
        scheduleRefresh(item.activityId);
      } catch (error) {
        const copy = reverseErrorCopy(error);
        if (activityIdRef.current === item.activityId) setLastError(copy.title);
        toast.error(copy.title, copy.description);
        emitScanFeedback('error', copy.title);
      }
    },
    [scheduleRefresh, toast],
  );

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

  const warnScan = useCallback((message: string) => {
    const now = Date.now();
    if (now - lastWarnAtRef.current < 1800) return;
    lastWarnAtRef.current = now;
    emitScanFeedback('warning', message);
  }, []);

  const enqueue = useCallback(
    (item: QueueItem) => {
      if (queueRef.current.length >= QUEUE_LIMIT) return;
      queueRef.current.push(item);
      setPendingCount(queueRef.current.length);
      void drain();
    },
    [drain],
  );

  const handleDetect = useCallback(
    (text: string) => {
      const parsed = parseQrPayload(text);
      const token = parsed.token;
      if (!token) {
        warnScan('识别到的内容不是签到码');
        return;
      }

      const targetId = activityIdRef.current || parsed.activityId || '';
      if (!targetId) {
        toast.warning('请先选择一个进行中的活动');
        warnScan('请先选择一个进行中的活动');
        return;
      }

      const now = Date.now();
      const last = seenRef.current.get(token);
      if (last && now - last < TOKEN_COOLDOWN_MS) return;
      if (seenRef.current.size > 80) seenRef.current.clear();
      seenRef.current.set(token, now);

      enqueue({ token, activityId: targetId, direction: directionRef.current });
    },
    [enqueue, toast, warnScan],
  );

  const submitManual = useCallback(() => {
    const raw = manualToken.trim();
    if (!raw) {
      toast.error('请先粘贴学生码文本');
      warnScan('请先粘贴学生码文本');
      return;
    }
    const parsed = parseQrPayload(raw);
    const token = parsed.token ?? raw;
    const targetId = activityIdRef.current || parsed.activityId || '';
    if (!targetId) {
      toast.error('请先选择活动');
      warnScan('请先选择活动');
      return;
    }
    seenRef.current.set(token, Date.now());
    enqueue({ token, activityId: targetId, direction: directionRef.current });
    setManualToken('');
  }, [enqueue, manualToken, toast, warnScan]);

  const cameraActive = Boolean(activity) && !cameraFailure;
  const directionHint =
    DIRECTION_OPTIONS.find((item) => item.value === direction)?.hint ?? '';

  return (
    <PageContainer maxWidth="wide">
      <PageHeader
        title="扫学生码"
        breadcrumb={
          <Link to="/checkin" className="inline-flex items-center gap-1 hover:text-fg">
            <ArrowLeft className="size-3.5" aria-hidden />
            返回签到
          </Link>
        }
        description="连续扫描学生「我的签到码」完成现场代签，相机持续取流不中断"
        actions={
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="size-3.5" />}
            loading={activitiesQuery.isFetching}
            onClick={() => void activitiesQuery.refetch()}
          >
            刷新活动
          </Button>
        }
      />

      {!isOfficer ? (
        <InlineNotice tone="warning" title="权限提示">
          扫学生码代签需要班委权限；当前身份提交会被服务端拒绝。
        </InlineNotice>
      ) : null}

      {!classCode ? (
        <Card>
          <EmptyState
            title="还没有选择班级"
            description="在右上角切换到一个班级工作区后，才能为这个班的学生代签。"
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:items-start [&>*]:min-w-0">
          <div className="space-y-4">
            <SectionBlock title="扫码配置" description="选择进行中的活动与登记方向">
              <div className="space-y-3">
                <Field label="当前活动" htmlFor="scan-activity">
                  {activitiesQuery.isLoading ? (
                    <Skeleton className="h-10 w-full rounded-[10px]" />
                  ) : activities.length === 0 ? (
                    <p className="text-[12.5px] text-fg-muted">
                      没有「进行中」且开启签到的活动。请先发布活动，或把活动状态改回进行中。
                    </p>
                  ) : (
                    <Select
                      id="scan-activity"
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

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <QuickPills
                    aria-label="登记方向"
                    value={direction}
                    onChange={setDirection}
                    options={DIRECTION_OPTIONS.map((opt) => ({
                      value: opt.value,
                      label: opt.label,
                    }))}
                  />
                  <span className="text-[11.5px] text-fg-subtle">{directionHint}</span>
                </div>

                <div className="flex items-start gap-2 rounded-[10px] bg-surface-2 px-3 py-2">
                  <MapPin className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                  <div className="min-w-0 flex-1 text-[11.5px] leading-relaxed text-fg-muted">
                    {point
                      ? `已获取位置（${point.accuracy > 0 ? `精度约 ±${Math.round(point.accuracy)} 米` : '精度未知'}），整轮扫场复用。`
                      : geoFailure
                        ? `${geoFailure.title}：${geoFailure.message}（代签不强制定位，可继续扫）`
                        : locating
                          ? '正在获取当前定位…'
                          : '尚未获取定位'}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={locating}
                    onClick={() => void refreshGeo()}
                  >
                    重新定位
                  </Button>
                </div>
              </div>
            </SectionBlock>

            <SectionBlock
              title={
                <span className="inline-flex items-center gap-1.5">
                  <ScanLine className="size-4 text-brand" aria-hidden />
                  连续扫码取景器
                </span>
              }
              actions={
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
              }
            >
              <div className="space-y-3">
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
                  <InlineNotice
                    tone="warning"
                    action={
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setCameraFailure(null);
                          setCameraKey((prev) => prev + 1);
                        }}
                      >
                        重试摄像头
                      </Button>
                    }
                  >
                    {cameraFailure.message}
                  </InlineNotice>
                ) : !activityId ? (
                  <p className="text-[12px] text-fg-subtle">选好活动后相机自动开启。</p>
                ) : (
                  <p className="text-[11.5px] leading-relaxed text-fg-subtle">
                    扫到即入队提交，相机不中断；直接对准下一位同学的二维码即可。
                  </p>
                )}

                {lastError ? (
                  <p className="flex items-center gap-1.5 rounded-[8px] bg-danger-soft px-2.5 py-1.5 text-[12px] text-danger">
                    <CircleAlert className="size-3.5 shrink-0" aria-hidden />
                    {lastError}
                  </p>
                ) : null}

                <div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full justify-start"
                    leftIcon={<Keyboard className="size-3.5" />}
                    onClick={() => setManualOpen((prev) => !prev)}
                    aria-expanded={manualOpen}
                  >
                    {manualOpen ? '收起手动粘贴' : '相机不可用？手动粘贴学生码'}
                  </Button>

                  {manualOpen ? (
                    <div className="mt-2 space-y-2 rounded-xl border border-border bg-surface-2/60 p-3">
                      <Field
                        label="学生码文本"
                        hint="学生点「复制码文本给班委手输」后发给你的那串字符"
                      >
                        <Input
                          value={manualToken}
                          onChange={(event) => setManualToken(event.target.value)}
                          placeholder="粘贴学生码文本"
                          autoComplete="off"
                          spellCheck={false}
                          className="font-mono"
                        />
                      </Field>
                      <Button
                        block
                        leftIcon={<UserRoundCheck className="size-4" />}
                        loading={scanMutation.isPending}
                        onClick={submitManual}
                      >
                        提交并继续扫
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
            </SectionBlock>
          </div>

          <div className="space-y-3">
            <SectionBlock
              title={
                <span className="inline-flex items-center gap-1.5">
                  <UserRoundCheck className="size-4 text-brand" aria-hidden />
                  本次已代签
                </span>
              }
              badge={<Badge tone="brand">{records.length} 人</Badge>}
              actions={
                records.length > 0 ? (
                  <Button variant="ghost" size="sm" onClick={() => setRecords([])}>
                    清空列表
                  </Button>
                ) : undefined
              }
              padded={false}
            >
              {records.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    size="sm"
                    icon={<ScanLine className="size-4" />}
                    title="还没有扫到码"
                    description="扫到的同学会按时间倒序列在这里，包含姓名、时间与状态。"
                  />
                </div>
              ) : (
                <ul className="max-h-[65vh] divide-y divide-border overflow-y-auto">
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
            </SectionBlock>

            <p className="rounded-[10px] bg-surface-2 px-3 py-2 text-[11.5px] leading-relaxed text-fg-subtle">
              {activity
                ? `当前活动「${activity.title}」· 学生码 30 秒一换；重复扫同一人自动幂等去重，不会重复计分。`
                : '学生码 30 秒一换，扫到过期码时让学生刷新「我的签到码」再扫。'}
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
    </PageContainer>
  );
}
