import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CalendarCheck,
  CircleAlert,
  Clock,
  CircleCheck,
  LogOut,
  MapPin,
  RefreshCw,
  ScanLine,
  Undo2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { ApiError, errorMessage } from '@/lib/api';
import { ScanCheckinDialog } from './ScanCheckinDialog';
import { OverrideRequestDialog } from './OverrideRequestDialog';
import { checkinApi } from './api';
import { formatDistance, isFenceRedacted, locateBest, previewFence } from './geo';
import {
  checkoutOpenAt as checkoutOpensAt,
  describeCheckinError,
  selfCheckinBlock,
  windowsOf,
} from './selfCheckin';
import type { GeoFailure, GeoPoint } from './geo';
import { checkinKeys } from './keys';
import {
  CHECKIN_STATUS_META,
  PHASE_META,
  derivePhase,
  formatCountdown,
  formatDateTime,
  formatDateTimeFull,
  formatTimeOfDay,
  methodsLabel,
} from './meta';
import type { ActivityDetail, CheckinDirection } from './types';

/** 状态不允许自助签到时的说明（对齐后端 `ACTIVITY_STATUS_MESSAGE`） */
export interface SelfCheckinPanelProps {
  activity: ActivityDetail;
}

interface SubmitVars {
  activityId: string;
  direction: CheckinDirection;
  point?: GeoPoint | null;
}

/**
 * 学生视角的签到 / 签退区（契约 §1、§2）。
 *
 * 判定顺序：
 *  1. `phase`（服务端优先，旧后端用 `derivePhase` 本地兜底）决定按钮形态：
 *     `checkin|late` → 我要签到；`checkout` → 我要签退；`ended|before` → 禁用 + 说明；
 *  2. 有 `policy.fence` 才请求定位（无围栏不弹权限框），并把坐标随提交带上；
 *  3. 失败按 `code` 分情况：`fence_outside` / `location_required` / `credential_required`。
 */
export function SelfCheckinPanel({ activity }: SelfCheckinPanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [scanOpen, setScanOpen] = useState(false);
  /** 扫码要做的方向：签到还是签退（活动开了二维码时，两个方向都扫同一张码） */
  const [scanDirection, setScanDirection] = useState<'in' | 'out'>('in');
  const [point, setPoint] = useState<GeoPoint | null>(null);
  const [failure, setFailure] = useState<GeoFailure | null>(null);
  const [locating, setLocating] = useState(false);
  /** 当前活跃操作的所属活动；用于拦截切换活动后才返回的过期响应 */
  const activityIdRef = useRef(activity.id);
  activityIdRef.current = activity.id;
  const opLockRef = useRef<string | null>(null);
  /** 本次会话确认过的签退时间（后端未回 `myCheckout` 时靠它显示「已签退」） */
  const [checkedOutAt, setCheckedOutAt] = useState<string | null>(null);
  /** 申请补签（相机不可用 / 定位失败时的逃生口） */
  const [overrideOpen, setOverrideOpen] = useState(false);
  /** 补哪一侧：默认补签到；「忘扫签退」入口会置成 out */
  const [overrideDirection, setOverrideDirection] = useState<'in' | 'out'>('in');
  const openOverride = (dir: 'in' | 'out') => {
    setOverrideDirection(dir);
    setOverrideOpen(true);
  };

  /**
   * 切活动时清掉本地状态。
   *
   * TanStack Router 换参数**不重挂载**组件，所以 `checkedOutAt` / `point` / `failure`
   * 会从上个活动带过来 —— B 活动会直接显示「你已完成签退 + A 的时间」，
   * 签到按钮整块被替换掉，学生以为已经签过了。围栏预览也会用上次的坐标。
   */
  useEffect(() => {
    setCheckedOutAt(null);
    setPoint(null);
    setFailure(null);
    setScanDirection('in');
    setOverrideOpen(false);
    setLocating(false);
    opLockRef.current = null;
  }, [activity.id]);

  const mine = activity.myCheckin;
  const myCheckout = activity.myCheckout ?? null;
  const outAt = myCheckout?.checkedAt ?? checkedOutAt;

  const methods = useMemo(() => activity.policy?.methods ?? [], [activity.policy?.methods]);
  const hasQr = methods.includes('qr');
  const hasLocation = methods.includes('location');
  const fence = activity.policy?.fence ?? null;
  /*
    窗口与闸门统一走 `selfCheckin.ts` —— 它们此前在首页、详情页各写了一遍，
    已经因此出过两次事故（围栏误判）。这里不再自己算 `endAt − windowMin`。
  */
  const windows = windowsOf(activity);
  const windowMin = windows.windowMin;
  const allowCheckout = Boolean(activity.policy?.allowCheckout);

  const phase = activity.phase ?? derivePhase(activity);
  const phaseMeta = PHASE_META[phase];
  /*
    `selfCheckinBlock` 同时表达两件事：
      · 活动状态不允许（草稿/暂停/结束/取消/归档/未开签到）
      · 只能由班委代签（methods 只有 manual）—— 这条以前详情页没有，
        会渲染一颗点了必然报错的签到按钮
  */
  const gate = selfCheckinBlock(activity);
  const statusBlocked = gate ? gate.message : null;

  /* 圆心被服务端归零时（学生视角）不预览距离，见 geo.isFenceRedacted */
  // 与服务端/首页同一判据（含定位精度容差），不能本地用裸距离把学生误判成圈外
  const preview = point && fence && !isFenceRedacted(fence) ? previewFence(point, fence) : null;
  const previewDist = preview?.distM ?? null;
  const previewOutside = preview?.outside ?? false;

  // 服务端给了 canCheckin/canCheckout 就用它（相位唯一权威），否则按 phase 本地兜底
  const canCheckIn =
    (activity.canCheckin ?? (phase === 'checkin' || phase === 'late')) &&
    !mine &&
    Boolean(activity.checkinEnabled) &&
    /* 只能找班委 / 状态不对时不给可点的签到按钮 */
    !gate;
  /**
   * 签退窗口 = [endAt − windowMin, endAt + windowMin]（2026-12-06 定）。
   * 服务端会给 canCheckout，但界面还得自己算「什么时候开」，否则窗口没开时
   * 按钮照样可点 —— 今天那次自习就连着被误点三次。
   */
  /*
    与服务端 `resolvePhase()` / `checkinDeadline()` 同源的开放时刻，见 selfCheckin.checkoutOpenAt：
    常规活动是 lateUntil，短活动是 checkinEnd（不能直接用 lateUntil）。
  */
  const checkoutOpenAt = checkoutOpensAt(activity);

  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const checkoutReady = !checkoutOpenAt || clock >= checkoutOpenAt.getTime();
  /** 还要等多久（毫秒）；未开时才能算出来 */
  const checkoutWaitMs = checkoutOpenAt ? Math.max(0, checkoutOpenAt.getTime() - clock) : 0;

  const canCheckOut =
    (activity.canCheckout ?? (phase === 'checkout' && Boolean(mine))) && !outAt;

  const invalidate = useCallback((activityId: string) => {
    void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(activityId), exact: true });
    void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
    void queryClient.invalidateQueries({ queryKey: checkinKeys.myCheckinsPrefix });
    void queryClient.invalidateQueries({ queryKey: checkinKeys.attendance(activityId) });
    void queryClient.invalidateQueries({ queryKey: checkinKeys.todoPrefix });
  }, [queryClient]);

  /**
   * 失败分诊：返回 true 表示已经给过提示，调用方不要再兜一层 toast。
   *
   * 文案表统一走 `selfCheckin.describeCheckinError` —— 服务端 25 个 code
   * 全覆盖，且和 `/checkin` 首页共用同一份，不会出现"同一个错误两个页面两种说法"。
   */
  const handleSubmitError = (err: unknown): boolean => {
    if (!(err instanceof ApiError)) return false;
    const details = (err.details ?? {}) as Record<string, unknown>;
    const shown = describeCheckinError(err.code, details, {
      distM: previewDist,
      radius: fence?.radius ?? null,
      serverMessage: err.message,
    });
    /* 围栏外单独用一条常驻提示（带重试按钮），其余走 toast */
    if (shown.tone === 'outside') {
      setFailure({ kind: 'outside', title: shown.title, message: shown.message });
    } else if (shown.tone === 'closed') {
      setFailure({ kind: 'unavailable', title: shown.title, message: shown.message });
    }
    toast.error(shown.title, shown.message);
    return true;
  };

  const mutation = useMutation({
    mutationFn: (vars: SubmitVars) =>
      checkinApi.selfCheckin(vars.activityId, {
        direction: vars.direction,
        ...(vars.point
          ? { lat: vars.point.lat, lng: vars.point.lng, accuracy: vars.point.accuracy }
          : {}),
    }),
    onSuccess: (data, submitted) => {
      invalidate(submitted.activityId);
      if (activityIdRef.current !== submitted.activityId) return;
      if (opLockRef.current === submitted.activityId) opLockRef.current = null;
      if (submitted.direction === 'out') {
        setCheckedOutAt(data.checkedAt);
        if (data.duplicated) {
          toast.info('重复提交', `你在 ${formatDateTime(data.checkedAt)} 已签退过`);
        } else {
          toast.success('已签退', `${formatDateTime(data.checkedAt)} · ${data.methodLabel}`);
        }
      } else if (data.duplicated) {
        /**
         * 待审的记录不能报成「已签到」——学生以为算数了，其实班委还没批。
         * 这是风控升级（时间/距离/共用设备异常）后最常见的结果。
         */
        if (data.reviewStatus === 'pending') {
          toast.info('已在等待审批', `你在 ${formatDateTime(data.checkedAt)} 提交过签到，班委审批后才计入出勤`);
        } else {
          toast.info(
            '重复提交',
            `你在 ${formatDateTime(data.checkedAt)} 已签到过（${data.statusLabel}）`,
          );
        }
      } else if (data.status === 'late') {
        toast.success('已签到（迟到）', `${formatDateTime(data.checkedAt)} · ${data.methodLabel}`);
      } else {
        toast.success('已签到', `${formatDateTime(data.checkedAt)} · ${data.methodLabel}`);
      }
    },
    onError: (err, vars) => {
      if (activityIdRef.current !== vars.activityId) return;
      if (opLockRef.current === vars.activityId) opLockRef.current = null;
      if (handleSubmitError(err)) return;
      toast.error(errorMessage(err));
    },
  });

  /**
   * 取一次定位。
   *
   * 触发条件是「配了围栏 **或** 开了定位签到」——
   * 原来只看围栏，于是「开了定位但没配围栏」的活动不会取坐标，
   * 而扫码+定位是合取（两项都要满足），后端会回 location_required。
   */
  const resolvePoint = async (): Promise<
    { ok: true; point: GeoPoint | null; activityId: string } | { ok: false }
  > => {
    const id = activityIdRef.current;
    if (!fence && !hasLocation) return { ok: true, point: null, activityId: id };
    setFailure(null);
    setLocating(true);
    const result = await locateBest();
    // 定位期间切了活动：旧结果不能写进新活动
    if (activityIdRef.current !== id) return { ok: false };
    setLocating(false);
    if (!result.ok) {
      setFailure(result.failure);
      toast.error(result.failure.title, result.failure.message);
      return { ok: false };
    }
    setPoint(result.point);
    return { ok: true, point: result.point, activityId: id };
  };

  const retryLocate = async () => {
    if (!fence && !hasLocation) return;
    if (opLockRef.current) return;
    const id = activityIdRef.current;
    opLockRef.current = id;
    setFailure(null);
    setLocating(true);
    const result = await locateBest();
    if (activityIdRef.current !== id) return;
    setLocating(false);
    if (!result.ok) {
      setFailure(result.failure);
      if (opLockRef.current === id) opLockRef.current = null;
      return;
    }
    setPoint(result.point);
    if (opLockRef.current === id) opLockRef.current = null;
  };

  const startAction = async (next: CheckinDirection) => {
    if (opLockRef.current) return;
    const id = activityIdRef.current;
    opLockRef.current = id;
    let keepLock = false;
    if (statusBlocked) {
      if (opLockRef.current === id) opLockRef.current = null;
      toast.error(statusBlocked);
      return;
    }
    try {
      const located = await resolvePoint();
      if (!located.ok) return;
      if (activityIdRef.current !== located.activityId) return;

      /**
       * 方向统一按「时间 + 状态」判，签到和签退走同一套流程（2026-12-06）：
       *   活动开了二维码 → 扫大屏码（码是活动级的，方向由这一次要做什么决定）
       *   只开定位      → 坐标即凭证，直接提交
       * 后端也做同样的判定，所以学生忘了点哪个也不会写错。
       */
      const qr = hasQr;
      if (qr) {
        setScanDirection(next);
        setScanOpen(true);
        return;
      }
      keepLock = true;
      mutation.mutate({ activityId: located.activityId, direction: next, point: located.point });
    } finally {
      if (!keepLock && opLockRef.current === id) opLockRef.current = null;
    }
  };

  // 纯报名型活动：整个签到区不出现按钮
  if (!activity.checkinEnabled) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-[15px] font-semibold">我的签到</CardTitle>
        </CardHeader>
        <p className="text-[12px] text-fg-muted">该活动只做报名，未开启签到。</p>
      </Card>
    );
  }

  const pendingCheckout = Boolean(mine) && allowCheckout && !outAt && phase !== 'before';

  return (
    <>
      <Card>
        <CardHeader>
          <div className="min-w-0">
            <CardTitle className="text-[15px] font-semibold">我的签到</CardTitle>
            <p className="mt-1 text-[12px] text-fg-muted">
              签到窗口：开始前 {windowMin} 分钟开放 · 方式：{methodsLabel(methods)}
              {/* 扫码和定位都开时必须同时满足，不写清楚学生会以为「扫完就行」 */}
              {hasQr && hasLocation ? '（两项都要满足）' : ''}
              {fence ? ` · 需在 ${formatDistance(fence.radius)} 内打卡` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Badge tone={phaseMeta.tone} dot>
              {phaseMeta.label}
            </Badge>
            {mine ? (
              <Badge tone={CHECKIN_STATUS_META[mine.status]?.tone ?? 'neutral'} size="md" dot>
                {mine.statusLabel}
              </Badge>
            ) : (
              <Badge tone="neutral" size="md">
                未签到
              </Badge>
            )}
            {outAt ? (
              <Badge tone="success">已签退</Badge>
            ) : pendingCheckout ? (
              <Badge tone="warning">{phase === 'ended' ? '未签退' : '待签退'}</Badge>
            ) : null}
          </div>
        </CardHeader>

        <div className="space-y-2.5">
          {/* 相位说明（按钮上方） */}
          {phase === 'late' && canCheckIn ? (
            <p className="flex items-start gap-1.5 rounded-card border border-warning/40 bg-warning-soft px-3 py-2 text-[12px] text-fg">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
              迟到时段，将记为迟到
            </p>
          ) : null}
          {phase === 'before' ? (
            <p className="rounded-card border border-border bg-surface-2 px-3 py-2 text-[12px] text-fg-muted">
              签到尚未开放：{formatDateTimeFull(openFrom(activity))} 起可签到（开始前 {windowMin} 分钟）。
            </p>
          ) : null}
          {phase === 'ended' ? (
            <div className="rounded-card border border-border bg-surface-2 px-3 py-2.5">
              <p className="text-[12px] text-fg-muted">
                活动已结束，签到与签退通道均关闭。
              </p>
              {/*
                没签到就结束 —— 这是「申请补签」该出现的地方。
                已签到的人不该看到这条（他不需要补签，点了还会被后端回 already_recorded），
                所以下面按 mine 分开：没签到给补签，签到没签退给补签退（在按钮区）。
              */}
              {!mine ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2 h-11"
                  leftIcon={<Undo2 className="size-3.5" />}
                  onClick={() => openOverride('in')}
                >
                  申请补签
                </Button>
              ) : null}
            </div>
          ) : null}

          {/* 围栏：只在有 fence 时才出现，也只有这时才会请求定位权限 */}
          {fence ? (
            <div className="space-y-1.5 rounded-card border border-border bg-surface-2 px-3 py-2.5">
              <p className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
                <MapPin className="size-3.5 text-brand" aria-hidden />
                需在教室 {formatDistance(fence.radius)} 内打卡
              </p>
              {point ? (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-fg-muted">
                  <span className="tabular-nums">
                    距教室 {formatDistance(previewDist)} / 需在 {formatDistance(fence.radius)} 内
                  </span>
                  {point.accuracy ? (
                    <span className="text-fg-subtle">精度 ±{point.accuracy} 米</span>
                  ) : null}
                  <Badge tone={previewOutside ? 'warning' : 'success'}>
                    {previewOutside ? '预览：偏出围栏' : '预览：范围内'}
                  </Badge>
                </p>
              ) : (
                <p className="text-[12px] text-fg-subtle">
                  点下方按钮时才会请求定位；定位仅用于判定距离，不会持续跟踪。
                </p>
              )}
            </div>
          ) : null}

          {/*
            定位失败的提示块必须**独立于围栏**渲染。
            原来它嵌在 `fence ? ...` 里面，于是「开了定位但没配围栏」的活动
            定位失败后只剩一个瞬时 toast，没有可点的重试入口 —— 学生只能干看着。
          */}
          {failure ? (
            <div className="flex items-start gap-2 rounded-card border border-warning/40 bg-warning-soft px-3 py-2.5">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-medium text-fg">{failure.title}</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-fg-muted">{failure.message}</p>
                <Button
                  variant="link"
                  size="sm"
                  className="mt-1 h-11 text-[12px] sm:h-7"
                  loading={locating}
                  leftIcon={<RefreshCw className="size-3.5" />}
                  onClick={() => void retryLocate()}
                >
                  重试定位
                </Button>
              </div>
            </div>
          ) : null}

          {/* 已有签到记录 */}
          {mine ? (
            <div className="rounded-card border border-border bg-surface-2 px-3 py-3">
              <p className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
                <CalendarCheck className="size-4 text-success" aria-hidden />
                你已完成签到
              </p>
              <p className="mt-1 text-[12px] text-fg-muted">
                {formatDateTimeFull(mine.checkedAt)} · {mine.methodLabel}
                {mine.remark ? ` · ${mine.remark}` : ''}
              </p>
            </div>
          ) : null}

          {/*
            主按钮区做 sticky 底栏。
            学生扫码进来第一件事就是签到，让按钮随滚动跑掉等于让他找。
            `bottom` 避开底部 Tab 栏，`pb` 留出安全区。
          */}
          <div className="sticky bottom-[calc(var(--cp-bottombar-h,0px)+8px)] z-10 -mx-1 rounded-card bg-surface/95 px-1 py-2 backdrop-blur">
          {outAt ? (
            <div className="rounded-card border border-success/35 bg-success-soft px-3 py-3">
              <p className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
                <CircleCheck className="size-4 text-success" aria-hidden />
                你已完成签退
              </p>
              <p className="mt-1 text-[12px] text-fg-muted">{formatDateTimeFull(outAt)}</p>
            </div>
          ) : (
            <div className="space-y-2">
              {canCheckOut ? (
                <>
                  <Button
                    size="lg"
                    block
                    className="h-12 text-[15px]"
                    leftIcon={<LogOut className="size-4" />}
                    loading={locating || mutation.isPending}
                    disabled={Boolean(statusBlocked) || locating || !checkoutReady}
                    onClick={() => void startAction('out')}
                  >
                    {/*
                      条件写成 `checkoutReady || !checkoutOpenAt` 而不是只判
                      `checkoutReady`：这样 TypeScript 能在 else 分支里把
                      `checkoutOpenAt` 收窄为非空，不必再用 `!` 断言。

                      运行时本来也安全（`checkoutReady` 定义为
                      「没有开放时刻」或「已到开放时刻」），但那个安全性
                      依赖两处逻辑保持同步，将来改一处就会崩。
                    */}
                    {checkoutReady || !checkoutOpenAt
                      ? '我要签退'
                      : `${formatTimeOfDay(checkoutOpenAt.toISOString())} 后可签退`}
                  </Button>
                  {checkoutReady ? (
                    <p className="text-[11px] text-fg-subtle">
                      签退只记录离场时间，不会覆盖你的签到状态。
                    </p>
                  ) : (
                    <p className="flex items-center justify-center gap-1.5 text-[12px] text-fg-muted">
                      <Clock className="size-3.5" aria-hidden />
                      还有 {formatCountdown(checkoutWaitMs)} 开放签退
                    </p>
                  )}
                </>
              ) : phase === 'checkout' ? (
                <>
                  <Button size="lg" block className="h-12 text-[15px]" leftIcon={<LogOut className="size-4" />} disabled>
                    我要签退
                  </Button>
                  <p className="flex items-start gap-1.5 text-[12px] text-warning">
                    <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    {/*
                      phase 已经是 checkout，说明签退窗口**正开着**。
                      此时没签到的人不能签退 —— 原因不是「结束了」，而是缺签到记录。
                      原来这句写「签退已经结束」，学生以为来晚了直接放弃。
                    */}
                    {mine
                      ? '当前不可签退（可能已签退，或签退窗口已关闭）。'
                      : '你还没有签到记录，先签到才能签退；来不及的话找班委补签'}
                  </p>
                </>
              ) : canCheckIn ? (
                <>
                  <Button
                    size="lg"
                    block
                    className="h-12 text-[15px]"
                    leftIcon={<ScanLine className="size-4" />}
                    loading={locating || mutation.isPending}
                    disabled={Boolean(statusBlocked) || locating}
                    onClick={() => void startAction('in')}
                  >
                    我要签到
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="lg"
                    block
                    className="h-12 text-[15px]"
                    leftIcon={<CalendarCheck className="size-4" />}
                    disabled
                  >
                    {statusBlocked
                      ? '暂不可签到'
                      : phase === 'before'
                        ? '签到未开放'
                        : /* 已结束但自己没签退：说「签到已结束」自相矛盾，徽章那行还写着未签退 */
                          mine
                          ? '未签退，请找班委补录'
                          : '签到已结束'}
                  </Button>
                  {/*
                    只在**签退结束之后**给这条入口：
                      · 还没到签退窗口 → 学生自己点签退就行，不该引导去补
                      · 窗口内        → 同上
                      · 已结束        → 走的时候忘了扫，此时才需要申请
                    条件用 phase === 'ended'（活动整体结束），不是「当前不能签退」——
                    后者在窗口没开时也成立，会把正常流程也说成「忘扫」。
                  */}
                  {mine && !outAt && allowCheckout && phase === 'ended' ? (
                    <Button
                      variant="outline"
                      block
                      className="h-11"
                      leftIcon={<Undo2 className="size-4" />}
                      onClick={() => openOverride('out')}
                    >
                      忘扫签退？申请补签退
                    </Button>
                  ) : null}
                  <p className="text-[11px] text-fg-subtle">{statusBlocked ?? phaseMeta.hint}</p>
                </>
              )}
            </div>
          )}
          </div>

          {statusBlocked ? (
            <p className="flex items-start gap-1.5 text-[12px] text-warning">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {statusBlocked}
            </p>
          ) : (
            <p className="text-[11px] text-fg-subtle">
              签到由服务端判定：窗口内为「已签到」，超窗但在结束前为「迟到」
              {fence ? '；定位只用于围栏判定，越界会被服务端拒绝' : ''}
              {hasLocation ? '；本活动支持定位签到' : ''}。
            </p>
          )}
        </div>
      </Card>

      {/* 扫码签到：把本次定位坐标一起带上 */}
      <ScanCheckinDialog
        open={scanOpen}
        onOpenChange={(open) => {
          setScanOpen(open);
          if (!open) setScanDirection('in');
        }}
        activityId={activity.id}
        activityTitle={activity.title}
        direction={scanDirection}
        location={point}
        onAskOfficer={() => setOverrideOpen(true)}
      />

      <OverrideRequestDialog
        open={overrideOpen}
        onOpenChange={setOverrideOpen}
        direction={overrideDirection}
        activityId={activity.id}
        activityTitle={activity.title}
        defaultReason={
          hasQr && hasLocation
            ? '相机和定位都用不了，请班委帮忙代签'
            : hasQr
              ? '相机用不了，扫不了大屏二维码，请班委代签'
              : '定位用不了，请班委代签'
        }
      />
    </>
  );
}

/** 签到窗口开放时刻 = startAt - windowMin */
function openFrom(activity: ActivityDetail): string {
  const windowMin = activity.policy?.windowMin ?? 15;
  const start = new Date(activity.startAt).getTime();
  return new Date(start - windowMin * 60_000).toISOString();
}
