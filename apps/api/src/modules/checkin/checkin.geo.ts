/**
 * 定位打卡的纯几何计算（补齐契约 §2）。
 *
 * 与 `checkin.phase.ts` 一样只放纯函数：围栏判定既要在写库前硬拒（403），
 * 又要在风控里记 `out_of_fence`，两处必须用同一套公式，不能各写一遍。
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/** 活动围栏：`policy.fence`，radius 单位米 */
export interface FenceSpec extends LatLng {
  radius: number;
}

/** 浏览器上报的定位精度超过这个值只记风控（契约 §2） */
export const LOW_ACCURACY_M = 100;

/**
 * 精度容差的上限。
 *
 * 容差本身是 `min(accuracy, MAX_ACCURACY_TOLERANCE_M)` —— 不设上限的话，
 * 一个 2 公里外的坐标配一个「精度 2000 米」就能随便过围栏。
 * 100 米足够覆盖校园里的室内漂移：YG09 到 YG03 两栋楼相距约 570 米，
 * 150 + 100 = 250 米的判定半径碰不到隔壁楼。
 */
export const MAX_ACCURACY_TOLERANCE_M = 100;

/**
 * 由上报精度推出的围栏容差（米）。
 *
 * ## 为什么必须把精度算进判定
 *
 * `accuracy` 是**68% 置信半径**：真实位置有 68% 的概率落在以「上报点」为圆心、
 * `accuracy` 为半径的圆内。所以只要这个圆和围栏相交，就**没有依据断定人在圈外**。
 *
 * 原来这里是严格的 `dist > radius`，完全没用精度 —— 2026-12-09 晚的实测：
 * 全班 31 人里 30 人都签到成功（距离 0–25 米，精度 9–40 米），
 * 唯独一位同学连续 8 次被 403 `fence_outside`，最后靠班委手动代签。
 * 室内定位靠 WiFi/基站推算，首次定位常常偏出几百米；同一部手机换个时刻
 * 又能拿到好结果 —— 于是表现为「有的同学能签有的不能」「同一个人一会能一会不能」。
 *
 * 判定改为：`dist > radius + tolerance` 才算圈外。
 *
 * 返回 0 的情况：没传精度、精度非有限数、精度 ≤ 0。
 * 老客户端不传 accuracy 时行为与改造前一致。
 */
export function accuracyTolerance(accuracy?: number | null): number {
  if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy <= 0) return 0;
  return Math.min(accuracy, MAX_ACCURACY_TOLERANCE_M);
}

/** 地球平均半径（IUGG），Haversine 用 */
const EARTH_RADIUS_M = 6_371_000;

const toRad = (deg: number) => (deg * Math.PI) / 180;

/**
 * Haversine 大圆距离（米）。
 * `from` 一般是围栏圆心，`to` 是上报坐标；对称，交换不影响结果。
 */
export function distanceMeters(from: LatLng, to: LatLng): number {
  const dLat = toRad(to.lat - from.lat);
  const dLng = toRad(to.lng - from.lng);
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 是否拿到了可用坐标（NaN / 越界 / 缺字段都算没有） */
export function hasPosition(position: { lat?: number | null; lng?: number | null }): position is LatLng {
  const { lat, lng } = position;
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90) return false;
  if (lng < -180 || lng > 180) return false;
  return true;
}

/** 米数取整：DB 里 distM 是 Int */
export function roundMeters(meters: number): number {
  if (!Number.isFinite(meters) || meters < 0) return 0;
  return Math.round(meters);
}

export interface FenceVerdict {
  /** 有没有可用坐标 */
  hasPosition: boolean;
  /** 距圆心米数；无坐标时为 null */
  distM: number | null;
  /** `dist > radius + tolerance` 才算圈外（见 `accuracyTolerance`） */
  outside: boolean;
  /** 围栏半径，便于错误详情与前端提示 */
  radius: number | null;
  /** 坐标可用但精度过差（> LOW_ACCURACY_M） */
  lowAccuracy: boolean;
  /** 实际生效的精度容差（米），便于错误详情与排障 */
  tolerance: number;
}

/**
 * 围栏判定（唯一实现）。
 * `position` 缺坐标时 `outside=false`——「没坐标要不要拒」是业务判断（400 location_required）
 * 由调用方决定，几何层不替它决定。
 */
export function evaluateFence(
  fence: FenceSpec | undefined | null,
  position: { lat?: number | null; lng?: number | null },
  accuracy?: number | null,
): FenceVerdict {
  const lowAccuracy = typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > LOW_ACCURACY_M;
  const tolerance = accuracyTolerance(accuracy);
  if (!fence) {
    return { hasPosition: hasPosition(position), distM: null, outside: false, radius: null, lowAccuracy, tolerance: 0 };
  }
  if (!hasPosition(position)) {
    return { hasPosition: false, distM: null, outside: false, radius: fence.radius, lowAccuracy, tolerance };
  }
  const meters = distanceMeters(fence, position);
  return {
    hasPosition: true,
    distM: roundMeters(meters),
    /* 精度圆与围栏相交就不判圈外 —— 判据是「能否证明他在外面」，不是「上报点是否在外面」 */
    outside: meters > fence.radius + tolerance,
    radius: fence.radius,
    lowAccuracy,
    tolerance: roundMeters(tolerance),
  };
}
