/**
 * 定位打卡的几何与浏览器定位封装（契约 §2）。
 *
 * 只做三件事，不碰 React：
 *  1. `haversineMeters` —— 与服务端同公式的距离预览（米）；
 *  2. `locate` —— `navigator.geolocation` 的 Promise 化，并把失败按
 *     **不支持 / 非安全上下文 / 拒绝 / 超时 / 拿不到** 分情况给文案；
 *  3. `formatDistance` —— 「距教室 N 米」的统一口径。
 *
 * 注意：围栏判定以服务端为准（403 `fence_outside`），这里的距离只用于预览与文案，
 * 不做硬拦截 —— 现场 GPS 漂移很常见，服务端按上报坐标算。
 */

const EARTH_RADIUS_M = 6_371_000;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export interface GeoPoint {
  lat: number;
  lng: number;
  /** 浏览器上报的精度（米，68% 置信半径） */
  accuracy: number;
}

export type GeoFailureKind =
  /** 浏览器根本没有 geolocation API */
  | 'unsupported'
  /** 非 HTTPS（局域网 http）—— 浏览器会直接静默拒绝 */
  | 'insecure'
  /** 用户/系统拒绝了定位权限 */
  | 'denied'
  /** 超时（室内、地下室最常见） */
  | 'timeout'
  /** 定位服务给了错误，或坐标系拿不到 */
  | 'unavailable'
  /** 服务端判定越界（403 `fence_outside`），文案由 details.distM / radius 拼 */
  | 'outside';

export interface GeoFailure {
  kind: GeoFailureKind;
  /** 一句话标题，直接进 toast 标题 */
  title: string;
  /** 给用户看的下一步建议 */
  message: string;
}

export type LocateResult = { ok: true; point: GeoPoint } | { ok: false; failure: GeoFailure };

const FAILURES: Record<GeoFailureKind, GeoFailure> = {
  unsupported: {
    kind: 'unsupported',
    title: '当前浏览器不支持定位',
    message: '请换用手机浏览器（Chrome / Safari / 微信内置）打开，或让班委代签。',
  },
  insecure: {
    kind: 'insecure',
    title: '当前页面不是安全连接',
    message: '浏览器只在 HTTPS 下允许定位。请用 https 地址打开，或让班委代签。',
  },
  denied: {
    kind: 'denied',
    title: '定位权限被拒绝',
    message: '点地址栏左侧的锁形/定位图标，把本站设为「允许」后重试。',
  },
  timeout: {
    kind: 'timeout',
    title: '定位超时',
    message: '室内信号弱时常见，请靠近窗边或到室外再试一次。',
  },
  unavailable: {
    kind: 'unavailable',
    title: '拿不到当前位置',
    message: '请确认手机「定位服务 / GPS」已打开；安卓还需允许浏览器使用精确定位。',
  },
  outside: {
    kind: 'outside',
    title: '你在围栏外',
    message: '走到教室范围内再重试；距离以服务端判定为准。',
  },
};

/**
 * 精度容差上限（米）。**必须与服务端 `checkin.geo.ts` 的
 * `MAX_ACCURACY_TOLERANCE_M` 保持一致** —— 两边判据不同就会出现
 * 「本地放行、服务端 403」或者反过来。
 */
export const MAX_ACCURACY_TOLERANCE_M = 100;

/** 由上报精度推出容差：`accuracy` 是 68% 置信半径，见服务端同名函数的说明 */
export function accuracyTolerance(accuracy?: number | null): number {
  if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy <= 0) return 0;
  return Math.min(accuracy, MAX_ACCURACY_TOLERANCE_M);
}

/**
 * 围栏圆心是不是**被服务端归零了**。
 *
 * 学生视角不下发真实圆心（见 `activity.mapper.ts` 安全审查 M5），
 * 下发的是 `{ lat: 0, lng: 0, radius }`。`(0,0)` 在几内亚湾，
 * 拿它算距离会得到一万多公里 —— 于是每个学生都被判「围栏外」。
 *
 * 判据：纬经度同时为 0 就是"未知"。地球上没有学校建在 (0,0)。
 */
export function isFenceRedacted(fence?: { lat: number; lng: number } | null): boolean {
  if (!fence) return true;
  return fence.lat === 0 && fence.lng === 0;
}

export interface FencePreview {
  distM: number;
  radius: number;
  tolerance: number;
  /** 与服务端同一判据：`dist > radius + tolerance` 才算圈外 */
  outside: boolean;
}

/**
 * 前端围栏预览（不替代服务端判定，只决定"要不要白跑一次网络请求"）。
 *
 * 2026-12-09 修：这里原来也是严格的 `dist > radius`，于是**服务端已经放宽了、
 * 前端仍然把学生拦在本地**，一次请求都发不出去。两处判据必须同源。
 */
export function previewFence(
  point: GeoPoint,
  fence: { lat: number; lng: number; radius: number },
): FencePreview {
  const distM = haversineMeters(point, fence);
  const tolerance = accuracyTolerance(point.accuracy);
  return { distM, radius: fence.radius, tolerance, outside: distM > fence.radius + tolerance };
}

/** 纯前端预览用的 Haversine 距离（米），公式与服务端 `checkin.risk` 一致 */
export function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * `42 米` —— 围栏距离统一用米（契约文案固定为「距教室 N 米，需 X 米内」），
 * 公里会让「3.5 公里」和「100 米」失去可比性。
 */
export function formatDistance(meters: number | null | undefined): string {
  if (meters == null || !Number.isFinite(meters)) return '—';
  return `${Math.round(meters)} 米`;
}

/** 复用的失败对象（避免每处 new 一份，组件里可以 === 比较 kind） */
export function geoFailure(kind: GeoFailureKind): GeoFailure {
  return FAILURES[kind];
}

function isLocalhost(): boolean {
  if (typeof window === 'undefined') return false;
  const { hostname } = window.location;
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function classify(error: GeolocationPositionError): GeoFailureKind {
  // 1 PERMISSION_DENIED / 2 POSITION_UNAVAILABLE / 3 TIMEOUT
  if (error.code === error.PERMISSION_DENIED) return 'denied';
  if (error.code === error.TIMEOUT) return 'timeout';
  return 'unavailable';
}

export interface LocateOptions {
  /** 毫秒，默认 8s：再长学生就以为页面卡死了 */
  timeout?: number;
  /**
   * 允许复用多久内的缓存坐标。
   *
   * 默认 **0**（不复用）。原来给 30 秒，实践里出过问题：学生在路上点开页面
   * 缓存了一个"还在路上"的坐标，走到教室再点签到，30 秒内浏览器把**同一个
   * 旧坐标**又给回来 —— 于是连续几次都判圈外，过一会缓存过期了又能签。
   * 这正是"一会能签一会不能"的直接来源之一。
   */
  maximumAge?: number;
  /** 默认 true：校园楼里靠 WiFi 定位，highAccuracy 更容易命中 */
  highAccuracy?: boolean;
}

/**
 * 取一次当前位置。永不 reject —— 失败也 resolve 成 `{ ok:false, failure }`，
 * 调用方按 `failure.kind` 分情况给文案，不需要 try/catch。
 */
export function locate(options: LocateOptions = {}): Promise<LocateResult> {
  const { timeout = 8_000, maximumAge = 0, highAccuracy = true } = options;

  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    return Promise.resolve({ ok: false, failure: FAILURES.unsupported });
  }
  // 非安全上下文下 Chrome 会直接回调 PERMISSION_DENIED，先判定能给更准的文案
  if (typeof window !== 'undefined' && !window.isSecureContext && !isLocalhost()) {
    return Promise.resolve({ ok: false, failure: FAILURES.insecure });
  }

  return new Promise<LocateResult>((resolve) => {
    let settled = false;
    const finish = (result: LocateResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    // 兜底：极少数 WebView 既不回调成功也不回调失败
    const guard = window.setTimeout(
      () => finish({ ok: false, failure: FAILURES.timeout }),
      timeout + 2_000,
    );

    navigator.geolocation.getCurrentPosition(
      (position) => {
        window.clearTimeout(guard);
        const { latitude, longitude, accuracy } = position.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          finish({ ok: false, failure: FAILURES.unavailable });
          return;
        }
        finish({
          ok: true,
          point: {
            lat: latitude,
            lng: longitude,
            accuracy: Number.isFinite(accuracy) ? Math.round(accuracy) : 0,
          },
        });
      },
      (error) => {
        window.clearTimeout(guard);
        finish({ ok: false, failure: FAILURES[classify(error)] });
      },
      { enableHighAccuracy: highAccuracy, timeout, maximumAge },
    );
  });
}

export interface LocateBestOptions extends LocateOptions {
  /** 采样窗口（毫秒），默认 6 秒 */
  windowMs?: number;
  /** 拿到不差于这个精度的坐标就提前结束，默认 30 米 */
  targetAccuracy?: number;
}

/**
 * 取一次**尽量好**的位置：连续采样若干次，挑精度最好的那一份。
 *
 * ## 为什么单次 `getCurrentPosition` 不够
 *
 * 室内靠 WiFi / 基站推算，第一次回调常常是"粗略估计"（偏出几百米），
 * 一两秒后系统融合出更好的解才回调一次。只取第一次就相当于每次都在用最差的结果。
 * 2026-12-09 晚那次事故里，同一部手机换个时刻又能签 —— 典型的多解抖动。
 *
 * 做法：`watchPosition` 在窗口内收集样本，保留 accuracy 最小的一个；
 * 一旦精度达标（默认 ≤30 米）立刻收工，不白等满窗口。
 *
 * 不会 reject，语义与 `locate` 一致：失败也 resolve 成 `{ ok:false }`。
 */
export function locateBest(options: LocateBestOptions = {}): Promise<LocateResult> {
  const {
    timeout = 8_000,
    maximumAge = 0,
    highAccuracy = true,
    windowMs = 6_000,
    targetAccuracy = 30,
  } = options;

  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    return Promise.resolve({ ok: false, failure: FAILURES.unsupported });
  }
  if (typeof window !== 'undefined' && !window.isSecureContext && !isLocalhost()) {
    return Promise.resolve({ ok: false, failure: FAILURES.insecure });
  }

  return new Promise<LocateResult>((resolve) => {
    let settled = false;
    let watchId: number | null = null;
    let best: GeoPoint | null = null;
    let lastFailure: GeoFailure | null = null;

    const finish = (result: LocateResult) => {
      if (settled) return;
      settled = true;
      if (watchId !== null) {
        try {
          navigator.geolocation.clearWatch(watchId);
        } catch {
          /* 已经清过 */
        }
      }
      resolve(result);
    };

    const settleWithBestOr = (failure: GeoFailure) => {
      finish(best ? { ok: true, point: best } : { ok: false, failure });
    };

    // 兜底：极少数 WebView 既不回调成功也不回调失败
    window.setTimeout(() => settleWithBestOr(FAILURES.timeout), windowMs + 2_000);

    try {
      watchId = navigator.geolocation.watchPosition(
        (position) => {
          const { latitude, longitude, accuracy } = position.coords;
          if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
          const point: GeoPoint = {
            lat: latitude,
            lng: longitude,
            accuracy: Number.isFinite(accuracy) ? Math.round(accuracy) : 0,
          };
          /* accuracy 是 68% 置信半径：越小越可信。0/缺省按最差处理，避免"没精度"的样本胜出 */
          const score = (p: GeoPoint) => (p.accuracy > 0 ? p.accuracy : Number.MAX_SAFE_INTEGER);
          if (!best || score(point) < score(best)) best = point;
          if (best.accuracy > 0 && best.accuracy <= targetAccuracy) {
            finish({ ok: true, point: best });
          }
        },
        (error) => {
          lastFailure = FAILURES[classify(error)];
          /* 已经拿到过样本就先用着 —— 采样中途报错不该把前面有效的结果作废 */
          settleWithBestOr(lastFailure);
        },
        { enableHighAccuracy: highAccuracy, timeout, maximumAge },
      );
      // 窗口结束：窗口内没达标也把最好的那份交出去
      window.setTimeout(
        () => settleWithBestOr(lastFailure ?? FAILURES.timeout),
        windowMs,
      );
    } catch {
      finish({ ok: false, failure: FAILURES.unavailable });
    }
  });
}
