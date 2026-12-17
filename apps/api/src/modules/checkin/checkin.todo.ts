/**
 * 「签到页极简模式」的纯逻辑层：把「现在该签什么」算成一个一次性的快照条目。
 *
 * 和 `checkin.phase.ts` / `checkin.geo.ts` 一样只放纯函数（无 DB、无 Nest）：
 * 前端极简页要一次拿到结论，服务端的 `GET /checkin/todo` 只是取数 + 调这里，
 * 两者口径不可能漂移。
 *
 * 铁律：**相位只有一个来源**。本文件不重新推导 before/checkin/late/checkout/ended，
 * 一律接收 `resolvePhase` 的结果，自己只做「相位 + 我的记录 + 策略 → 能不能签」的判定。
 *
 * 判定口径（与 `CheckinService.selfCheckin` 一一对应，改一处必须改另一处）：
 *
 *   | 动作      | 条件                                                        |
 *   |----------|-------------------------------------------------------------|
 *   | checkin  | 相位 checkin/late 且「我」没有 direction='in' 记录             |
 *   | checkout | allowCheckout 且相位允许签退 且 已有 in 记录（approved/pending）|
 *   | none     | 其余                                                         |
 *
 * 签退前置「必须已有签到」来自写库侧（`checkout_without_checkin`）：待审的签到也算，
 * 被驳回/作废的不算，否则会给出一个提交必然 400 的按钮。
 */

import type { CheckinPolicy } from '@classplus/shared';
import {
  phaseAllowsCheckin,
  phaseAllowsCheckout,
  type CheckinPhase,
} from './checkin.phase';

/** 极简页能替用户做的事 */
export type TodoAction = 'checkin' | 'checkout' | 'none';

/**
 * 需要什么凭证；`null` = 当前无需动作。签到与签退都要过服务端
 * `resolveCredential`（2026-12-06 起签退不再免凭证），所以两者的
 * requirements 都由活动实际开启的方式推导。
 *
 * `qr+location` 表示**两样都要**：服务端的 `resolveCredential` 对每个开启的方式
 * 都单独校验，两个都开就是 AND。学生页只说「允许定位并签到」会让他点下去吃
 * 400 `credential_required`，所以这种组合必须如实报出来。
 */
export type TodoCredential = 'qr' | 'location' | 'qr+location' | 'manual' | null;

/** 判定只需要策略里的这几项（其余字段与「该签什么」无关） */
export type TodoPolicy = Pick<CheckinPolicy, 'methods' | 'allowCheckout' | 'fence'>;

/** 我的某条签到记录（`direction` 已由调用方分开） */
export interface TodoRecordState {
  status: string;
  /** 审批四态：pending/approved/rejected/revoked */
  reviewStatus: string;
}

/** 快照里的一条：字段顺序即对外契约顺序 */
export interface TodoItem {
  activityId: string;
  code: string;
  title: string;
  type: string;
  startAt: string;
  endAt: string;
  phase: CheckinPhase;
  action: TodoAction;
  /** 能不能完全自动完成：方式里含 `location` 且有围栏 */
  autoRunnable: boolean;
  /**
   * 我已获批本场请假。
   *
   * 为什么不直接把 action 置 none 就完事：客户端要能显示
   * 「已请假，无需签到」，而不是一个没有解释的空状态。
   * 同时**不拒绝**他签到 —— 请了假还来的人照样能签。
   */
  onLeave: boolean;
  /**
   * 这个活动是否要求签退。
   *
   * 为什么单列一个字段（2026-12-09 补）：`windows.checkoutEnd` 总是有值
   * （它是 `phaseWindows` 的产物，跟策略无关），客户端拿它判断
   * "要不要提醒签退"就会错 —— 实测「12-09 大学英语Ⅰ」没开签退，
   * 却被提示"12:20 可签退"。
   *
   * 真正的依据只有 `policy.allowCheckout`，所以直接下发。
   */
  allowCheckout: boolean;
  requires: TodoCredential;
  myCheckin: { status: string; checkedAt: string; method: string } | null;
  myCheckout: { status: string; checkedAt: string; method: string } | null;
  reason: string | null;
  /**
   * 相位窗口的精确边界。
   *
   * 为什么要下发：客户端的"倒计时 + 进度条"必须有准确的起止，
   * 靠 `startAt`/`endAt` 推不出来 —— 签到窗口是
   * `openFrom → lateFrom → checkinEnd → endAt → checkoutEnd` 这一串，
   * 由班委设的策略决定，只有服务端算得准。
   *
   * 客户端**不许自己按本地时钟重算相位**（时钟偏一分钟就可能把"迟到"
   * 判成"签到中"），这里给的边界只用于显示倒计时，相位仍以 `phase` 为准。
   */
  windows: {
    openFrom: string;
    lateFrom: string;
    checkinEnd: string;
    /** 活动/课程开始时刻。进度条按这一条时间轴走，不按签到窗口 */
    startAt: string;
    endAt: string;
    lateUntil: string;
    checkoutEnd: string;
      /**
       * 还能不能签到，直到这一刻。
       *
       * 开签退的活动 = checkin/late 两段中较晚的结束时刻
       * （常规活动是 `lateUntil` = endAt−W，短活动是 `checkinEnd`）；
       * 不开签退的活动 = `checkoutEnd`（endAt+W，补签窗口和签退窗口同一条边界）。
       * 客户端倒计时用它，别自己按 allowCheckout 分支算。
       */
    checkinUntil: string;
  };
}

export interface TodoEvalInput {
  phase: CheckinPhase;
  policy: TodoPolicy;
  myCheckin: TodoRecordState | null;
  myCheckout: TodoRecordState | null;
}

export interface TodoEval {
  action: TodoAction;
  autoRunnable: boolean;
  requires: TodoCredential;
  reason: string | null;
}

/**
 * `policy.methods` 是否开放了某个方式。
 * 用字符串数组比较：`@classplus/shared` 的 dist 类型可能滞后于 src（`location` 是后加的），
 * 直接 `.includes('location')` 会在类型层面报错，运行时语义不变。
 */
const methodOn = (policy: TodoPolicy, method: string): boolean =>
  (policy.methods as readonly string[]).includes(method);

/** 围栏必须四件套齐全才算「有围栏」（脏数据里出现过 radius=0 的空壳） */
function hasFence(policy: TodoPolicy): boolean {
  const fence = policy.fence;
  return (
    !!fence &&
    Number.isFinite(fence.lat) &&
    Number.isFinite(fence.lng) &&
    Number.isFinite(fence.radius) &&
    fence.radius > 0
  );
}

/** 签退是否成立：开启签退 + 有生效中的签到 + 还没签退 */
function canCheckout(input: TodoEvalInput): boolean {
  const { policy, myCheckin, myCheckout } = input;
  if (!policy.allowCheckout) return false;
  if (!myCheckin) return false;
  // 与 selfCheckin 同口径：待审也算「已签到」，驳回/作废不算
  if (myCheckin.reviewStatus !== 'approved' && myCheckin.reviewStatus !== 'pending') return false;
  return !myCheckout;
}

/**
 * 需要什么凭证来签到。
 *
 * 优先级刻意是「自动 > 输入最少」：
 *   1. 定位 + 围栏 —— 前端点一下就能完成，不需要学生知道任何东西
 *   2. 口令 —— 大屏上就写着，输 6 位比找码扫快
 *   3. 扫码 —— 要有大屏二维码可扫
 *   4. 定位（无围栏）—— 只上报坐标，服务端不做围栏判定
 *   5. 班委代签 —— 学生自己完不成，只能找班委
 */
function credentialFor(policy: TodoPolicy): TodoCredential {
  const qr = methodOn(policy, 'qr');
  const loc = methodOn(policy, 'location');
  /**
   * 服务端是「每个开启的方式都要满足」（AND），所以这里不能挑一个最省事的报。
   * `qr+location` 的真实操作是：**扫大屏码的同时带着定位**，两个都过才记账。
   */
  if (qr && loc) return 'qr+location';
  if (qr) return 'qr';
  if (loc) return 'location';
  if (methodOn(policy, 'manual')) return 'manual';
  return null;
}

/** `action === 'none'` 时给出「为什么现在没得签」，前端直接当灰字显示 */
function reasonFor(input: TodoEvalInput): string | null {
  const { phase, policy, myCheckin, myCheckout } = input;

  if (myCheckin && myCheckout) return '已签到并签退';
  if (myCheckin) {
    if (myCheckin.reviewStatus === 'pending') return '签到待班委审核';
    if (myCheckin.reviewStatus === 'rejected' || myCheckin.reviewStatus === 'revoked') {
      return '签到记录未生效';
    }
    if (!policy.allowCheckout) return '已签到';
    if (phase === 'ended') return '已签到，签退已截止';
    return '已签到';
  }

  if (phase === 'before') return '还没到签到时间';
  if (phase === 'checkout') return '签到已截止';
  if (phase === 'ended') return '活动已结束';
  return '未签到';
}

/** 相位 + 我的记录 + 策略 → 该做什么、要什么凭证、为什么不能做 */
export function evaluateTodo(input: TodoEvalInput): TodoEval {
  const autoRunnable = methodOn(input.policy, 'location') && hasFence(input.policy);

  let action: TodoAction = 'none';
  if (phaseAllowsCheckin(input.phase) && !input.myCheckin) {
    action = 'checkin';
  } else if (phaseAllowsCheckout(input.phase) && canCheckout(input)) {
    action = 'checkout';
  }

  return {
    action,
    autoRunnable,
    // 签到与签退走同一套凭证校验（selfCheckin 对 in/out 都调用
    // resolveCredential；仅班委 proxy / 个人反向码例外）。
    // `none` 没什么可提供的，给 null。
    requires: action === 'none' ? null : credentialFor(input.policy),
    reason: action === 'none' ? reasonFor(input) : null,
  };
}

/**
 * 排序优先级：「最该签的排前面」，checkout > checkin > late > before > ended。
 *
 * 「该签」比相位名更重要：签到中但已签到、开着签退的活动，此刻该做的是**签退**
 * （签退窗口正在关闭），所以先按 action 分档，再在同档里区分 checkin / late。
 * before 排在 ended 前面 —— 「快开始了」值得提醒，「早结束了」只配垫底。
 */
export function todoPriority(phase: CheckinPhase, action: TodoAction): number {
  if (action === 'checkout') return 0;
  if (action === 'checkin') return phase === 'late' ? 2 : 1;
  if (phase === 'before') return 3;
  return 4;
}

/**
 * 排序：优先级升序 → 开始时间升序（越早开始越急）→ activityId 升序（结果稳定可测）。
 * 就地排序会污染调用方的数组，这里返回新数组。
 */
export function sortTodoItems<T extends Pick<TodoItem, 'activityId' | 'phase' | 'action' | 'startAt'>>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const byPriority = todoPriority(a.phase, a.action) - todoPriority(b.phase, b.action);
    if (byPriority !== 0) return byPriority;
    const byStart = new Date(a.startAt).getTime() - new Date(b.startAt).getTime();
    if (byStart !== 0) return byStart;
    if (a.activityId === b.activityId) return 0;
    return a.activityId < b.activityId ? -1 : 1;
  });
}

/**
 * 下一个「即将开放签到」的时刻 = 所有 before 相位活动里最早的 `openFrom`。
 * 没有候选返回 null（前端就不显示倒计时）。
 */
export function earliestOpenFrom(items: readonly { phase: CheckinPhase; openFrom: Date }[]): Date | null {
  let best: Date | null = null;
  for (const item of items) {
    if (item.phase !== 'before') continue;
    if (!best || item.openFrom.getTime() < best.getTime()) best = item.openFrom;
  }
  return best;
}
