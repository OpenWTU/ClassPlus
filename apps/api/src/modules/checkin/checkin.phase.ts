/**
 * 相位（phase）—— 服务端唯一推导点（补齐契约 §1）。
 *
 * 为什么必须只有一份：活动详情、签到裁决、大屏三处都要「现在是哪个阶段」。
 * 各算各的就会出现在详情页能点签到、提交却被 400 的经典漂移。
 * 这里只放纯函数（无 DB、无 Nest），活动详情可以直接 import 复用。
 *
 * 定义（W = policy.windowMin，单位分钟）：
 *
 *   | 相位       | 条件                                                | 能做什么            |
 *   |-----------|-----------------------------------------------------|--------------------|
 *   | before    | now < startAt − W                                    | 都不能（too_early）  |
 *   | checkin   | startAt−W ≤ now ≤ min(startAt+W, endAt)              | 签到，记 present    |
 *   | late      | min(startAt+W,endAt) < now ≤ endAt − W               | 签到，记 late       |
 *   | checkout  | allowCheckout && endAt−W < now ≤ endAt + W           | **只能签退**        |
 *   | late(补)  | !allowCheckout && endAt−W < now ≤ endAt + W          | **仍能签到，记 late** |
 *   | ended     | now > endAt + W                                      | 都不能（window_closed）|
 *
 * 签到窗口：
 *   · 开签退   `[startAt−W, endAt−W]`（之后是签退窗口）
 *   · 不开签退 `[startAt−W, endAt+W]`（和签退窗口同一条结束边界）
 *
 * **2026-12-09 的口径变更**：不开签退的活动原来在 `endAt − W` 就 `ended`，
 * 等于下课前三十分钟就停止收人；而课程还在上。现在补签窗口拉到 `endAt + W`，
 * 「整场活动什么时候结束」对两种活动在时间轴上完全一致。
 *
 * **2026-12-06 的口径变更**（注释此前停留在旧行为，会误导后来人改回去）：
 *   1. `late` 上界从 `endAt` 收到 `endAt − W`（`lateUntil`）：签退窗口一开就不再收人。
 *   2. `phaseAllowsCheckout` 只认 `checkout`。原来 checkin/late 也算，
 *      导致 9:41 就能给 11:30 结束的活动签退，班委和学生都会误点。
 *
 * 注意 `checkin` 的上界取 `min(startAt+W, endAt)`：契约同时规定了
 * 「签到窗口止于 endAt」，当活动短于 2W 时若只用 `startAt+W` 就会出现
 * 活动结束后还能签到。两句话冲突时以窗口定义为准。
 *
 * **短活动（时长 < 2W）**：`lateUntil < lateFrom`，`late` 段为空，且
 * `checkout` 的起点早于 `checkinEnd`。所有「现在能不能签退」的判断都必须
 * 用 `phaseAllowsCheckout(resolvePhase(...))`，不要自己拿 `endAt − W` 比 ——
 * 那会让方向翻转和相位闸门各说各话，学生整个活动期间都签不上。
 */

import type { CheckinPolicy } from '@classplus/shared';

/** 一分钟的毫秒数（相位换算只用得到这一个常数） */
export const MINUTE_MS = 60_000;

export type CheckinPhase = 'before' | 'checkin' | 'late' | 'checkout' | 'ended';

/** 推导相位所需的全部输入（刻意只用原始类型，便于纯函数单测与活动详情复用） */
export interface PhaseTiming {
  startAt: Date;
  endAt: Date;
  /** policy.windowMin，分钟 */
  windowMin: number;
  /** policy.allowCheckout */
  allowCheckout: boolean;
}

/** 四个时间边界，供 400 message / 前端倒计时使用 */
export interface PhaseWindows {
  /** startAt - W：签到开放时刻 */
  openFrom: Date;
  /** startAt + W：present / late 的分界 */
  lateFrom: Date;
  /** min(startAt + W, endAt)：正常签到的截止 */
  checkinEnd: Date;
  /** endAt：活动结束 */
  endAt: Date;
  /** endAt − W：签到彻底截止，同时是签退窗口的开启时刻（2026-12-06） */
  lateUntil: Date;
  /** endAt + W：签退截止 */
  checkoutEnd: Date;
}

export const PHASE_LABELS: Record<CheckinPhase, string> = {
  before: '未开始',
  checkin: '签到中',
  late: '迟到签到',
  checkout: '签退中',
  ended: '已结束',
};

/** 每种相位下能做什么，前端可直接用这句话做提示 */
export const PHASE_HINTS: Record<CheckinPhase, string> = {
  before: '签到尚未开始',
  checkin: '可以签到',
  late: '可以签到（将记为迟到）',
  checkout: '签到已截止，可以签退',
  ended: '签到与签退均已截止',
};

/** windowMin 脏数据兜底：非有限值或负数按 0 处理（等价于「没有宽限」） */
function safeWindowMin(windowMin: number): number {
  if (!Number.isFinite(windowMin) || windowMin < 0) return 0;
  return windowMin;
}

/**
 * 从活动时间 + 归一化后的策略拼出 PhaseTiming。
 * 入参只要 `windowMin/allowCheckout` 两个字段，活动详情侧可直接复用。
 */
export function phaseTimingOf(
  startAt: Date,
  endAt: Date,
  policy: Pick<CheckinPolicy, 'windowMin' | 'allowCheckout'>,
): PhaseTiming {
  return {
    startAt,
    endAt,
    windowMin: policy.windowMin,
    allowCheckout: policy.allowCheckout,
  };
}

export function phaseWindows(timing: PhaseTiming): PhaseWindows {
  const width = safeWindowMin(timing.windowMin) * MINUTE_MS;
  const openFrom = new Date(timing.startAt.getTime() - width);
  const lateFrom = new Date(timing.startAt.getTime() + width);
  const checkinEnd = new Date(Math.min(lateFrom.getTime(), timing.endAt.getTime()));
  const checkoutEnd = new Date(timing.endAt.getTime() + width);
  // 签到截止 = endAt − W；签退从这里开始，两段不重叠
  const lateUntil = new Date(timing.endAt.getTime() - width);
  return { openFrom, lateFrom, checkinEnd, endAt: timing.endAt, lateUntil, checkoutEnd };
}

/**
 * 相位推导（唯一实现）。
 * 比较全部用毫秒整数，边界一律「左闭右闭」，避免 Date 对象比较的毫秒误差。
 */
export function resolvePhase(timing: PhaseTiming, now: Date = new Date()): CheckinPhase {
  const w = phaseWindows(timing);
  const t = now.getTime();
  if (t < w.openFrom.getTime()) return 'before';
  if (t <= w.checkinEnd.getTime()) return 'checkin';
  if (t <= w.lateUntil.getTime()) return 'late';
  if (t <= w.checkoutEnd.getTime()) {
    /*
      结束边界 = endAt + W，两种活动都一样，区别只在"这段能做什么"：

        · 开签退 → `checkout`，只能签退
        · 不开签退 → 仍然 `late`，**还能签到**（记迟到）

      原来不开签退的活动在 `endAt − W` 就直接 `ended` ——
      于是 20:00–21:25 的课，21:10 之后人就坐在教室里也签不了，
      而课程还要上到 21:25。学生到得晚一点就等于自动缺勤，这不合理。
      现在补签窗口和签退窗口共用同一条结束边界，两种活动的"整场活动
      持续到什么时候"在时间轴上完全一致。
    */
    return timing.allowCheckout ? 'checkout' : 'late';
  }
  return 'ended';
}

/** 该相位能不能签到（direction='in'） */
export function phaseAllowsCheckin(phase: CheckinPhase): boolean {
  return phase === 'checkin' || phase === 'late';
}

/**
 * 该相位能不能签退（direction='out'）。
 *
 * 只有 `checkout` 段成立 —— 也就是 `endAt − W` 之后。
 * 原来 checkin/late 也算，理由是「早退得有记录」，结果是活动进行到一半
 * 界面上就冒出「我要签退」，点下去又被时间闸门拒，提示还写着「签退」，
 * 学生根本分不清自己该做什么。
 */
export function phaseAllowsCheckout(phase: CheckinPhase): boolean {
  return phase === 'checkout';
}

/**
 * 最后一次还能签到的时刻（与 `resolvePhase` + `phaseAllowsCheckin` 同源）。
 *
 * 开签退：签到覆盖 checkin 与 late 两段。通常 late 段止于 `lateUntil`，
 * 但短活动（时长 < 2W）里 `lateUntil` 早于 `checkinEnd`，checkin 段一直开到
 * `checkinEnd`，此时上界应是两者中较晚的那个。
 * 不开签退：补签窗口一路开到 `checkoutEnd`。
 */
export function checkinDeadline(timing: PhaseTiming): Date {
  const w = phaseWindows(timing);
  if (!timing.allowCheckout) return w.checkoutEnd;
  return new Date(Math.max(w.checkinEnd.getTime(), w.lateUntil.getTime()));
}

/** 相位 → 签到状态（present/late）；不可签到的相位返回 null */
export function statusForPhase(phase: CheckinPhase): 'present' | 'late' | null {
  if (phase === 'checkin') return 'present';
  if (phase === 'late') return 'late';
  return null;
}

/** 相位是否已经过了签退截止（早退判定的前置条件） */
export function isCheckoutOverdue(timing: PhaseTiming, now: Date = new Date()): boolean {
  return now.getTime() > phaseWindows(timing).checkoutEnd.getTime();
}
