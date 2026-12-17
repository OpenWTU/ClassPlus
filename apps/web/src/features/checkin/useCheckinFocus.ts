/**
 * 极简签到页的状态机（学生视角，一个页面只回答一个问题：「我现在该签什么」）。
 *
 * 数据源只有一个：`GET /checkin/todo`（服务端推导相位 + 动作 + 需要的凭证）。
 * 前端**不**自己算相位，只做三件事：
 *  1. 把快照收敛成一个意图（见 `./todo.ts` 的 `pickFocus`）；
 *  2. 按方式分派动作：定位（可零点击）/ 定位或扫码/ 扫码（一个大按钮）/ 代签（零按钮）；
 *  3. 把结果与失败翻译成一句人话，并保证重复提交（`duplicated`）当成功。
 *
 * 诚实边界：浏览器只在 user gesture 内才容易给定位授权 → `needs-permission` 的主按钮
 * 就是那个手势。唯一的「零点击」发生在该 origin **已经** granted 且活动唯一时。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, errorMessage } from '@/lib/api';
import { useClassCode } from '@/lib/auth';
import { caps } from '@/lib/capability';
import { checkinApi } from './api';
import {
  formatDistance,
  geoFailure,
  haversineMeters,
  isFenceRedacted,
  locateBest,
  previewFence,
} from './geo';
import type { GeoFailure, GeoPoint } from './geo';
import { checkinKeys } from './keys';
import { CHECKIN_STATUS_LABELS } from '@classplus/shared';
import type { TodoCredential } from './types';
import { METHOD_LABELS, formatTimeOfDay, methodsLabel } from './meta';
import { credentialBlock, describeCheckinError } from './selfCheckin';
import { openAtMsOf, pickFocus, remainingMsOf } from './todo';
import type { FocusIntent } from './todo';
import type {
  ActivityDetail,
  CheckinDirection,
  CheckinResult,
  CheckinTodoSnapshot,
  TodoItem,
} from './types';

/** 页面的全部形态（设计规格里的 15 个态合并了 closed / error 的对外表现） */
export type FocusPhase =
  | 'resolving'
  | 'idle'
  | 'waiting'
  | 'needs-permission'
  | 'locating'
  | 'signing'
  | 'done'
  | 'done-out'
  | 'needs-qr'
  | 'manual'
  | 'outside-fence'
  /**
   * 已批假：结论卡不再给签到按钮。
   *
   * 单独一态而不是复用 `nothing` —— 页面要能明说
   * 「已请假，无需签到」，否则服务端已经批了假，界面却像什么都没发生。
   */
  | 'on-leave'
  | 'nothing'
  | 'closed'
  | 'error';

export interface FocusNotice {
  kind: 'error' | 'closed';
  title: string;
  message: string;
}

export interface CheckinFocusApi {
  phase: FocusPhase;
  intent: FocusIntent;
  item: TodoItem | null;
  detail: ActivityDetail | null;
  snapshot: CheckinTodoSnapshot | null;

  /* ---- 展示用文案 ---- */
  methods: string[];
  methodsText: string;
  fenceRadius: number | null;
  radiusText: string | null;
  remainingMs: number | null;
  openInMs: number | null;
  openAtText: string | null;
  endAtText: string | null;
  startAtText: string | null;
  /** 当前签到需要的凭证：`qr+location` 表示两样都要（服务端 AND） */
  credential: TodoCredential | null;
  /**
   * 本人**实际签到**的时刻（HH:mm）。
   * 和 `startAtText`（活动开始时间）不是一回事 —— 迟到 20 分钟的人
   * 前者是 18:20、后者是 18:00，结论卡写错了看起来像数据出错。
   */
  checkedInText: string | null;
  /** 解析超过 300ms 才为 true（UI 用它决定画不画骨架） */
  slowResolving: boolean;
  /** 原始状态（present/late/…），颜色与文案由 UI 决定 */
  status: string | null;
  statusText: string | null;
  checkedAtText: string | null;
  methodText: string | null;
  distText: string | null;
  duplicated: boolean;
  reason: string | null;
  nextItem: TodoItem | null;
  otherActiveCount: number;
  notice: FocusNotice | null;
  geoFailure: GeoFailure | null;
  locatingLong: boolean;
  retryCount: number;
  compact: boolean;
  result: CheckinResult | null;
  canCheckout: boolean;
  isPending: boolean;
  /** 本次已取到的坐标（扫码签到要一起带上，否则围栏活动会回 location_required） */
  point: GeoPoint | null;

  /* ---- 动作 ---- */
  requestLocation: () => void;
  retryLocate: () => void;
  checkout: () => void;
  retry: () => void;
}

/** 定位失败 → 一句人话（拒绝/非 HTTPS 的文案按设计规格改写，其余复用 `geoFailure`） */
function noticeOfGeo(failure: GeoFailure): FocusNotice {
  if (failure.kind === 'denied') {
    return {
      kind: 'error',
      title: '定位权限被关掉了',
      message: '点地址栏左侧的锁形图标，把「位置」改成允许后重试；也可以让班委代签。',
    };
  }
  if (failure.kind === 'insecure') {
    return {
      kind: 'error',
      title: '浏览器只在 HTTPS 下允许定位',
      message: '当前地址不是安全连接，定位接口会被浏览器静默拒绝。换成 https 地址打开，或让班委代签。',
    };
  }
  return { kind: 'error', title: failure.title, message: failure.message };
}

const asNumber = (value: unknown, fallback: number | null): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/**
 * 快照里的 status 是字符串（后端 enum），这里给中文兜底。
 * 取 shared 的同一份 —— 原来前端抄了一份，`leave` 就是抄漏过的那一档。
 */
const METHOD_STATUS_FALLBACK = CHECKIN_STATUS_LABELS;

export interface UseCheckinFocusOptions {
  /**
   * 是否允许「权限已授予时自动取位置并提交」。
   * 班委视图顶部的小卡传 `false`：它只是回显状态，不该再打一枪定位/提交。
   */
  autoRun?: boolean;
  /**
   * 需要扫码凭证时打开扫码弹窗（由页面持有弹窗状态）。
   * 签退与签到同一套凭证要求：方法里开了 qr，签退也要先扫码，
   * 不能直接发一个没有 token 的提交。
   */
  onNeedQr?: (direction: CheckinDirection) => void;
}

export function useCheckinFocus(options: UseCheckinFocusOptions = {}): CheckinFocusApi {
  const autoRun = options.autoRun ?? true;
  const onNeedQr = options.onNeedQr;
  const classCode = useClassCode();
  const queryClient = useQueryClient();

  /* ------------------------------------------------------------------ 数据 */

  const todoQuery = useQuery({
    queryKey: checkinKeys.todo(classCode),
    /**
     * 把当前工作区传给服务端：queryKey 变化本身不会改变返回内容，
     * 必须让请求真的带上 classCode，否则切班后拿到的还是旧数据。
     */
    queryFn: () => checkinApi.todo(classCode),
    staleTime: 15_000,
  });
  const refetchTodo = todoQuery.refetch;

  const snapshot = todoQuery.data ?? null;
  /**
   * 刚提交成功的活动 id —— 让结论卡「钉」在它身上，见 `pickFocus` 的 `pinnedId`。
   *
   * 不加它会怎样：晚自习签退成功后快照一刷新，`phase='before'` 的下一场课
   * 就在降级阶梯里胜出，屏上直接变成「明天 08:00 开签」倒计时，
   * 学生看不到自己签退成功没有。这个 state 把结论卡钉在刚操作的活动上。
   */
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const intent = useMemo<FocusIntent>(
    () => pickFocus(snapshot?.items ?? [], { pinnedId }),
    [snapshot, pinnedId],
  );
  const item = intent.item;
  const activityId = item?.activityId ?? null;

  /**
   * 详情只用来补三件快照里没有的信息：`policy.fence`（围栏半径，决定文案和预览距离）、
   * `policy.methods`（决定「改用扫码」这类降级入口）、以及我的记录的方法/距离。
   * 失败不阻塞主流程 —— 页面退回纯快照口径，绝不因此卡在 loading。
   */
  const detailQuery = useQuery({
    queryKey: checkinKeys.detail(activityId ?? 'none'),
    queryFn: () => checkinApi.detail(activityId as string),
    enabled: Boolean(activityId),
    staleTime: 10_000,
    retry: 0,
  });
  const detail = detailQuery.data ?? null;

  /* ------------------------------------------------------------ 本地机器态 */

  const [result, setResult] = useState<CheckinResult | null>(null);
  const [point, setPoint] = useState<GeoPoint | null>(null);
  const [locating, setLocating] = useState(false);
  const [locatingSince, setLocatingSince] = useState<number | null>(null);
  const [geoFailed, setGeoFailed] = useState<GeoFailure | null>(null);
  const [notice, setNotice] = useState<FocusNotice | null>(null);
  const [outside, setOutside] = useState<{ distM: number | null; radius: number | null } | null>(null);
  const [compact, setCompact] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [permission, setPermission] = useState<PermissionState | 'unknown'>('unknown');

  /**
   * 当前时刻（按服务端时钟校准）。倒计时/自动翻面都以服务端 `now` 为准：
   * 学生手机快或慢几分钟时，拿本地时钟算会把「已开放」提前/延后。
   *
   * `snapshot.now` 是那次响应生成时的服务端时间，`dataUpdatedAt` 是本地
   * 收到响应的时刻，两者之差就是时钟偏移；再叠加本地经过的时间即可。
   */
  const serverNow = useMemo(() => {
    const server = snapshot?.now ? new Date(snapshot.now).getTime() : NaN;
    if (!Number.isFinite(server)) return now;
    return now + (server - todoQuery.dataUpdatedAt);
  }, [now, snapshot?.now, todoQuery.dataUpdatedAt]);

  /** 每个活动只自动跑一次（避免失败后无限重试把电池烧掉） */
  const autoTriedRef = useRef<string | null>(null);
  /**
   * `onError` 里要读「当下的」预览距离 / 围栏半径 —— 但把 mutation 关进这两个值的
   * 依赖环会让它每次渲染都重建。用 ref 取最新值，闭环断开。
   */
  const previewDistRef = useRef<number | null>(null);
  const fenceRadiusRef = useRef<number | null>(null);
  /** 当前活跃操作的所属活动 id：防止连点与切活动后的过期回调落到新活动上 */
  const activityIdRef = useRef<string | null>(activityId);
  activityIdRef.current = activityId;
  const opLockRef = useRef<string | null>(null);

  /* --------------------------------------------------------------- 权限读取 */

  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const permissions = navigator.permissions;
    if (!permissions || typeof permissions.query !== 'function') return;
    let cancelled = false;
    permissions
      .query({ name: 'geolocation' as PermissionName })
      .then((status) => {
        if (!cancelled) setPermission(status.state);
      })
      .catch(() => {
        /* 不支持 query 的浏览器保持 unknown → 走 needs-permission，绝不静默假装已授权 */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /* ------------------------------------------------------- 换活动就清空机器 */

  /**
   * pin 的有效期：90 秒。
   *
   * 为什么需要过期而不是永久 pin：签退完晚自习之后，结论卡钉在晚自习上是好事，
   * 但如果一直钉着，学生就永远看不到「明天的课几点开签」。90 秒够看完结果
   * （签到/签退的成功卡本来就只读一眼），然后自然回到正常排序。
   *
   * 不清 `result` —— 卡片内容还在，只是不再强制占据焦点位。
   */
  useEffect(() => {
    if (!pinnedId) return;
    const timer = window.setTimeout(() => setPinnedId(null), 90_000);
    return () => window.clearTimeout(timer);
  }, [pinnedId]);

  useEffect(() => {
    setResult(null);
    setPoint(null);
    setLocating(false);
    setLocatingSince(null);
    setGeoFailed(null);
    setNotice(null);
    setOutside(null);
    setCompact(false);
    setRetryCount(0);
    opLockRef.current = null;
  }, [activityId]);

  /* ------------------------------------------------------------- 提交 mutation */

  const mutation = useMutation({
    mutationFn: (vars: {
      activityId: string;
      direction: CheckinDirection;
      point?: GeoPoint | null;
    }) => {
      return checkinApi.selfCheckin(vars.activityId, {
        direction: vars.direction,
        ...(vars.point
          ? { lat: vars.point.lat, lng: vars.point.lng, accuracy: vars.point.accuracy }
          : {}),
      });
    },
    onSuccess: (data, vars) => {
      const current = activityIdRef.current === vars.activityId;
      if (current) opLockRef.current = null;
      if (!current) {
        // 请求返回前已经切到别的活动：只刷新缓存，不把旧结果画到新活动上
        void queryClient.invalidateQueries({ queryKey: checkinKeys.todoPrefix });
        void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
        void queryClient.invalidateQueries({ queryKey: checkinKeys.myCheckinsPrefix });
        void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(vars.activityId), exact: true });
        void queryClient.invalidateQueries({ queryKey: checkinKeys.attendance(vars.activityId) });
        return;
      }
      // `duplicated=true` 是幂等成功：屏幕上就是结果，不弹错、不要求二次提交
      setResult(data);
      /**
       * 钉住刚操作的这条活动。
       * 必须在 invalidate 之前设 —— refetch 回来的快照里这条活动的
       * `action` 会变成 'none'，此时如果没有 pin，结论卡就会跳到别处。
       */
      setPinnedId(vars.activityId);
      /**
       * PWA 安装卡片的够格条件之一：完成过 1 次签到（`W-W-09`）。
       * 挑"签到成功"这个时刻，是因为用户此刻最有获得感 ——
       * 弹"装到桌面"顺理成章，而不是首屏打扰。
       */
      void import('@/lib/pwa/register').then((m) => m.noteCheckinDone());

      /**
       * 静默采集环境指纹（仅 Android 壳）。
       *
       * 这一步是"先采集、后判定"的数据来源：同一场活动里所有人都在
       * 同一个房间，WiFi / BLE 环境天然重合，事后统计这个重合就能
       * 反推出教室特征，再用它衡量每条签到记录的可信度。
       *
       * 放在成功回调里而不是签到前：采集必须对应一条真实存在的签到记录，
       * 服务端也会校验这一点，否则谁都能灌数据污染共识。
       *
       * 调用即返回（原生侧后台跑约 2.5 秒的 BLE 扫描），不影响交互。
       */
      // 触觉先给：这是"成功了"最直接的反馈
      caps.haptic('success');
      caps.env.sample(vars.activityId, vars.direction === 'out' ? 'out' : 'in');
      setNotice(null);
      setOutside(null);
      setGeoFailed(null);
      setLocating(false);
      setLocatingSince(null);
      setRetryCount(0);
      setCompact(false);
      void queryClient.invalidateQueries({ queryKey: checkinKeys.todoPrefix });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.myCheckinsPrefix });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(vars.activityId), exact: true });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.attendance(vars.activityId) });
      // 签退成功后没有别的可做；签到的结果由结论卡表达，不用 toast 抢焦点
      if (vars.direction === 'out') setPoint(null);
    },
    onError: (error, vars) => {
      if (activityIdRef.current !== vars.activityId) return;
      opLockRef.current = null;
      setLocating(false);
      setLocatingSince(null);
      if (!(error instanceof ApiError)) {
        setNotice({ kind: 'error', title: '签到没提交成功', message: errorMessage(error) });
        return;
      }
      const details = (error.details ?? {}) as Record<string, unknown>;
      /*
        文案表统一走 `selfCheckin.describeCheckinError` —— 与活动详情页同一份。
        此前这里只认 7 个 code、详情页只认 6 个，两头只有 2 个重叠，
        同一个错误在两个页面说法不同。
      */
      const text = describeCheckinError(error.code, details, {
        distM: previewDistRef.current,
        radius: fenceRadiusRef.current,
        serverMessage: error.message,
      });

      if (text.tone === 'outside') {
        setOutside({
          distM: asNumber(details.distM, previewDistRef.current),
          radius: asNumber(details.radius, fenceRadiusRef.current),
        });
        setNotice(null);
        setGeoFailed(null);
        return;
      }
      if (error.code === 'location_required') setGeoFailed(geoFailure('unavailable'));
      setNotice({
        kind: text.tone === 'closed' ? 'closed' : 'error',
        title: text.title,
        message: text.message,
      });
    },
  });

  /* --------------------------------------------------------------- 派生数据 */

  const fence = detail?.policy?.fence ?? null;
  const fenceRadius = fence?.radius ?? null;
  const methods = useMemo(() => detail?.policy?.methods ?? [], [detail?.policy?.methods]);
  const methodsText = methodsLabel(methods);
  /**
   * 本次动作是否必须扫码。
   *
   * 以服务端快照的 `requires` 为准（详情加载失败时它仍然可靠），
   * 详情里的 methods 作为补充。签退与签到同一套凭证要求。
   */
  const requiresQr =
    methods.includes('qr') ||
    Boolean(
      (intent.kind === 'checkin' || intent.kind === 'checkout') &&
        intent.item.requires?.includes('qr'),
    );
  /*
    学生视角拿到的圆心是 `(0,0)`（服务端刻意归零）。拿它算距离会得到一万多公里，
    界面上会显示「距签到点 10941 米」还会本地判圈外 —— 全是噪音。
    圆心未知时就不预览，距离交给服务端在提交响应里回。
  */
  const fenceKnown = !isFenceRedacted(fence);
  const previewDist = point && fence && fenceKnown ? haversineMeters(point, fence) : null;

  useEffect(() => {
    previewDistRef.current = previewDist;
    fenceRadiusRef.current = fenceRadius;
  }, [previewDist, fenceRadius]);

  const locationBlocked = useMemo<FocusNotice | null>(() => {
    if (intent.kind !== 'checkin') return null;
    if (intent.credential !== 'location') return null;
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      return noticeOfGeo(geoFailure('insecure'));
    }
    if (permission === 'denied') return noticeOfGeo(geoFailure('denied'));
    return null;
  }, [intent, permission]);

  const effectiveNotice = useMemo<FocusNotice | null>(() => {
    if (todoQuery.isError) {
      return { kind: 'error', title: '签到没加载出来', message: errorMessage(todoQuery.error) };
    }
    return notice ?? locationBlocked;
  }, [todoQuery.isError, todoQuery.error, notice, locationBlocked]);

  const resolving = todoQuery.isLoading || (Boolean(activityId) && detailQuery.isLoading);

  /**
   * 「在途超过 300ms」才把 resolving 的文案和细条拿出来。
   * 快网下用户只看到页面瞬间到位，不会闪一下骨架。
   */
  const [slowResolving, setSlowResolving] = useState(false);
  useEffect(() => {
    if (!resolving) {
      setSlowResolving(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowResolving(true), 300);
    return () => window.clearTimeout(timer);
  }, [resolving]);

  const phase = useMemo<FocusPhase>(() => {
    if (todoQuery.isError) return 'error';
    if (resolving) return 'resolving';
    if (effectiveNotice) return effectiveNotice.kind === 'closed' ? 'closed' : 'error';
    if (outside) return 'outside-fence';
    if (locating) return 'locating';
    if (mutation.isPending) return 'signing';
    if (result) return result.direction === 'out' ? 'done-out' : 'done';

    switch (intent.kind) {
      case 'on-leave':
        return 'on-leave';
      case 'checkout':
        // 已签到 + 签退窗口内：结论卡 + 「签退」次级动作
        return 'done';
      case 'done-in':
        // 班委代签的记录用「点名」的版式表达（「班委已代签 08:12」），不用签到成功的勾
        return intent.item.myCheckin?.method === 'manual' ? 'manual' : 'done';
      case 'done-out':
        return 'done-out';
      case 'waiting':
        return 'waiting';
      case 'closed':
        return 'closed';
      case 'nothing':
        return 'nothing';
      case 'checkin': {
        const credential = intent.credential;
        /**
         * `qr+location`：服务端要求两样都满足。先拿坐标，拿到后再引导扫码
         * —— 扫码弹窗会把 `point` 一起带上，扫完那一下才可能过。
         * 只报「定位」会让学生点下去吃 400 `credential_required`，还没别的出路。
         */
        if (credential === 'qr+location') {
          /**
           * 没坐标时进 `needs-permission`（按钮 = 「允许定位」），**不要**返回 `locating`。
           * `locating` 靠 autoRun 效应驱动，而那个效应只放行 `credential === 'location'`
           * —— 这里若返回 locating 就没人去取位置，页面永远卡在「正在获取位置」。
           * 拿到坐标后 runLocate 会直接 return（不提交），状态自然过渡到 needs-qr。
           */
          if (!point) return 'needs-permission';
          return 'needs-qr';
        }
        // 权限已授予 → 直接进「定位中」，不闪一下 idle；没授权（或本实例不自动跑）→ 授权态
        if (credential === 'location') {
          return permission === 'granted' && autoRun ? 'locating' : 'needs-permission';
        }
        if (credential === 'qr') return 'needs-qr';
        if (credential === 'manual') return 'manual';
        // 快照没给凭证（服务端旧版本）：退回「我要签到」的一次显式动作
        return 'idle';
      }
    }
  }, [
    todoQuery.isError,
    resolving,
    effectiveNotice,
    outside,
    locating,
    mutation.isPending,
    result,
    intent,
    permission,
    autoRun,
    // qr+location 要等坐标到手才切到「去扫码」
    point,
  ]);

  /* ------------------------------------------------------------------ 计时器 */

  /**
   * 只有屏幕上真的在走数字时才开 500ms 的 tick：等待倒计时、关窗倒计时、定位计时。
   * 其余状态空转没有任何意义（还会让折叠区跟着重渲染）。
   */
  const needsTick =
    locating ||
    intent.kind === 'waiting' ||
    phase === 'idle' ||
    phase === 'needs-qr';
  useEffect(() => {
    if (!needsTick) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [needsTick]);

  const openAtMs = openAtMsOf(item, detail?.policy?.windowMin ?? null);

  /* 等待态到点自动翻面：不让人盯着倒计时手点刷新 */
  useEffect(() => {
    if (intent.kind !== 'waiting') return;
    if (openAtMs == null) return;
    if (serverNow < openAtMs) return;
    void refetchTodo();
  }, [intent.kind, openAtMs, serverNow, refetchTodo]);

  /* 结论卡 2s 后原地缩成一行（不跳页、不动滚动位置） */
  useEffect(() => {
    if (!result) {
      setCompact(false);
      return;
    }
    const timer = window.setTimeout(() => setCompact(true), 2_000);
    return () => window.clearTimeout(timer);
  }, [result]);

  /* --------------------------------------------------------------- 取位置 */

  const runLocate = useCallback(
    async (direction: CheckinDirection) => {
      if (!activityId) return;
      if (opLockRef.current) return;
      opLockRef.current = activityId;
      setNotice(null);
      setOutside(null);
      setGeoFailed(null);
      setLocating(true);
      setLocatingSince(Date.now());
      const located = await locateBest({ timeout: 8_000, windowMs: 6_000 });
      // 定位期间切了活动：旧坐标/旧提交不能落到新活动上
      if (activityIdRef.current !== activityId) return;
      setLocating(false);
      setLocatingSince(null);
      const release = () => {
        if (activityIdRef.current === activityId) opLockRef.current = null;
      };

      if (!located.ok) {
        setGeoFailed(located.failure);
        setNotice(noticeOfGeo(located.failure));
        setRetryCount((count) => count + 1);
        release();
        return;
      }

      setPoint(located.point);

      // 前端预览围栏：明显偏出就停在「围栏外」，把重试权交给用户（判定最终仍以服务端为准）
      const target = detail?.policy?.fence ?? null;
      /*
        只有拿到**真实圆心**才做本地预判。

        学生视角圆心被归零成 (0,0)，直接算会得到一万多公里，
        于是所有学生都被拦在「围栏外」—— 而服务端其实会放行。
        症状就是「首页签不了，点进活动页能签」。
        圆心未知时跳过预判，把判定权完整交给服务端。
      */
      if (target && !isFenceRedacted(target)) {
        /*
          预览判据必须和服务端同源（`previewFence` 里含精度容差）。
          原来这里是裸的 `dist > radius`，服务端放宽之后前端仍会本地拦人，
          一次请求都发不出去 —— 那种"改了没效果"的 bug 最难查。
        */
        const preview = previewFence(located.point, target);
        if (preview.outside) {
          setOutside({ distM: preview.distM, radius: preview.radius });
          release();
          return;
        }
      }

      /**
       * `qr+location`：拿到坐标后**不能**直接提交。
       *
       * 服务端对每个开启的方式逐项校验（AND），缺 token 会回 400
       * `credential_required`。而那个错误会把 phase 推成 `error`，
       * 正好盖掉本该出现的 `needs-qr`（「去扫码」）——学生就卡在死路上了。
       * 这里拿到坐标就返回，让状态机自然过渡到 needs-qr，
       * 扫码弹窗会把 `point` 一起带上提交。
       */
      if (intent.kind === 'checkin' && intent.credential === 'qr+location') {
        release();
        return;
      }
      // 签退与签到同一套凭证：开了二维码就必须扫码，不能拿空 token 直接提交
      if (direction === 'out' && requiresQr) {
        release();
        onNeedQr?.('out');
        return;
      }

      mutation.mutate({ activityId, direction, point: located.point });
    },
    [activityId, detail, mutation, intent, requiresQr, onNeedQr],
  );

  /* 已授权 → 挂载即自动取位置并提交（唯一合法的零点击路径） */
  useEffect(() => {
    if (!autoRun) return;
    if (resolving) return;
    if (!activityId) return;
    if (intent.kind !== 'checkin') return;
    /**
     * 只有这两种需要坐标。`qr+location` 也放行：`runLocate` 内部对它会取完位置就
     * return（不提交），这样已授权的情况下学生能直接看到「去扫码」，
     * 不必先点一次「允许定位」。
     */
    if (intent.credential !== 'location' && intent.credential !== 'qr+location') return;
    if (permission !== 'granted') return;
    if (locationBlocked) return;
    if (autoTriedRef.current === activityId) return;
    autoTriedRef.current = activityId;
    void runLocate('in');
  }, [autoRun, resolving, activityId, intent, permission, locationBlocked, runLocate]);

  /* --------------------------------------------------------------- 对外动作 */

  const requestLocation = useCallback(() => {
    // 连点保护：已经在取位置/提交中就不要再来一枪
    if (locating || mutation.isPending || opLockRef.current) return;
    void runLocate('in');
  }, [locating, mutation.isPending, runLocate]);

  const retryLocate = useCallback(() => {
    if (locating || mutation.isPending || opLockRef.current) return;
    void runLocate(intent.kind === 'checkout' ? 'out' : 'in');
  }, [locating, mutation.isPending, runLocate, intent.kind]);

  const checkout = useCallback(() => {
    if (locating || mutation.isPending || opLockRef.current) return;
    const required = intent.kind === 'checkout' ? (intent.item.requires as string | null) : null;
    // 旧快照 requires=passcode / manual / null：服务端不会接受自助签退，界面也别发请求
    if (required === 'passcode' || required === 'manual' || required === null) return;
    if (fenceRadius != null) {
      void runLocate('out');
      return;
    }
    if (requiresQr && onNeedQr) {
      onNeedQr('out');
      return;
    }
    if (!activityId) return;
    opLockRef.current = activityId;
    mutation.mutate({ activityId, direction: 'out', point });
  }, [activityId, fenceRadius, intent, locating, requiresQr, mutation, onNeedQr, point, runLocate]);

  /**
   * 「重试」= 把上一步原样再来一次，而不是把人踢回起点：
   *  1. 快照本身没加载出来 → 重新拉快照；
   *  2. 定位失败过 → 重新取位置；
   *  3. 坐标已经在手上、只是提交失败 → 直接重提（不必再弹一次定位授权）。
   */
  const retry = useCallback(() => {
    if (locating || mutation.isPending || opLockRef.current) return;
    const failed = geoFailed;
    setRetryCount((count) => count + 1);
    setNotice(null);
    setOutside(null);
    setGeoFailed(null);

    /**
     * 方向必须跟着当前意图走。原来这三处都写死 'in'，于是：
     * 学生点「签退」→ 定位失败 → 点重试 → 提交的是**签到**，
     * 后端按幂等回 duplicated，卡片显示「你已经签过了」——
     * 学生以为签退成功，实际签退记录根本没写。
     */
    const dir = intent.kind === 'checkout' ? 'out' : 'in';

    if (todoQuery.isError) {
      void refetchTodo();
      return;
    }
    if (failed) {
      void runLocate(dir);
      return;
    }
    if (requiresQr && onNeedQr) {
      onNeedQr(dir);
      return;
    }
    if (point) {
      if (!activityId) return;
      opLockRef.current = activityId;
      mutation.mutate({ activityId, direction: dir, point });
      return;
    }
    void runLocate(dir);
  }, [
    activityId,
    geoFailed,
    locating,
    mutation,
    point,
    refetchTodo,
    runLocate,
    requiresQr,
    onNeedQr,
    todoQuery.isError,
    intent.kind,
  ]);

  /* --------------------------------------------------------------- 文案派生 */

  const mine = item?.myCheckin ?? null;
  const mineOut = item?.myCheckout ?? null;
  const resultOut = result?.direction === 'out';
  const checkoutDone = resultOut || Boolean(mineOut);

  const statusKey = (resultOut ? mineOut?.status : null) ?? result?.status ?? mine?.status ?? null;
  const checkedAt = resultOut
    ? (result?.checkedAt ?? mineOut?.checkedAt ?? null)
    : (result?.checkedAt ?? mine?.checkedAt ?? null);
  const methodKey = result?.method ?? mine?.method ?? null;
  const distM = (resultOut ? (result?.distM ?? detail?.myCheckout?.distM) : (result?.distM ?? detail?.myCheckin?.distM)) ?? null;

  const remainingMs = remainingMsOf(item, serverNow);
  const openInMs = openAtMs != null ? Math.max(0, openAtMs - serverNow) : null;
  const nextItem =
    snapshot?.items.find((entry) => entry.phase === 'before' && entry.activityId !== activityId) ??
    snapshot?.items.find((entry) => entry.phase === 'before') ??
    null;
  const otherActiveCount =
    snapshot?.items.filter(
      (entry) =>
        entry.activityId !== activityId &&
        (entry.action !== 'none' ||
          entry.phase === 'checkin' ||
          entry.phase === 'late' ||
          entry.phase === 'checkout'),
    ).length ?? 0;

  /**
   * 仅班委代签的活动学生自己签退也会被服务端 `credential_required` 拒绝；
   * 这种活动不该渲染一颗必然报错的「签退」按钮。
   */
  const selfCredentialBlocked =
    intent.kind === 'checkout'
      ? intent.item.requires === 'manual' ||
        intent.item.requires === null ||
        // 历史快照里的 passcode 已不再由服务端产出；旧缓存下同样不能自助签退
        (intent.item.requires as string) === 'passcode'
      : credentialBlock(methods) !== null;
  const canCheckout =
    !checkoutDone &&
    !selfCredentialBlocked &&
    (intent.kind === 'checkout' || Boolean(detail?.canCheckout));

  const locatingLong = locating && locatingSince != null && now - locatingSince > 8_000;

  return {
    phase,
    intent,
    item,
    detail,
    snapshot,
    methods,
    methodsText,
    fenceRadius,
    radiusText: fenceRadius != null ? formatDistance(fenceRadius) : null,
    remainingMs,
    openInMs,
    openAtText: openAtMs != null
      ? formatTimeOfDay(new Date(openAtMs))
      : item
        ? formatTimeOfDay(item.startAt)
        : null,
    endAtText: item ? formatTimeOfDay(item.endAt) : null,
    startAtText: item ? formatTimeOfDay(item.startAt) : null,
    /** 当前签到需要什么凭证（qr+location = 两样都要），供文案区分 */
    credential: intent.kind === 'checkin' ? intent.credential : null,
    checkedInText: (() => {
      const at = mine?.checkedAt ?? (result && result.direction !== 'out' ? result.checkedAt : null);
      return at ? formatTimeOfDay(at) : null;
    })(),
    slowResolving,
    status: statusKey,
    statusText: statusKey ? (METHOD_STATUS_FALLBACK[statusKey] ?? statusKey) : null,
    checkedAtText: checkedAt ? formatTimeOfDay(checkedAt) : null,
    methodText: methodKey ? (METHOD_LABELS[methodKey] ?? methodKey) : null,
    distText: distM != null ? formatDistance(distM) : null,
    duplicated: Boolean(result?.duplicated),
    reason: item?.reason ?? null,
    nextItem,
    otherActiveCount,
    notice: effectiveNotice,
    geoFailure: geoFailed,
    locatingLong,
    retryCount,
    compact,
    result,
    canCheckout,
    isPending: mutation.isPending,
    point,
    requestLocation,
    retryLocate,
    checkout,
    retry,
  };
}
