/**
 * 极简签到页的「意图解析」层 —— 把 `GET /checkin/todo` 的快照收敛成**一个**结论。
 *
 * 为什么不在页面里到处写 `if (item.action === …)`：
 *  1. 页面只该有两种东西：结论 + 一个动作。判定集中在这里，页面就不会再长出
 *     「候选列表 / 筛选 / 一排按钮」那套旧形态；
 *  2. 班委视图顶部那条「我今天要签到的」小卡复用同一份判定，不会出现两套口径；
 *  3. 纯函数、无 React、无请求 —— 改判定不必动 UI。
 *
 * 铁律：**相位只有一个来源**。这里读服务端下发的 `phase`，绝不按时间自己再算一遍
 * （本地时钟偏一分钟就可能把「迟到」判成「签到中」）。
 */

import type { CheckinPhase, TodoCredential, TodoItem } from './types';

/** 能立刻做点什么（签到 / 签退）的相位 */
export const ACTIVE_PHASES: readonly CheckinPhase[] = ['checkin', 'late', 'checkout'];

/**
 * 页面要渲染的那**一个**意图。
 * `checkin` 的 `credential` 决定渲染哪一态：location → 授权/定位，passcode → 页内口令框（已移除），
 * qr → 一个大按钮，manual → 零按钮。
 */
export type FocusIntent =
  /**
   * 已批假 —— 不催签到、也不给"我要签到"的主按钮。
   *
   * 为什么不复用 `nothing`：那样界面什么都不说，学生会以为漏了；
   * 单独一种意图才能显示「已请假，无需签到」。
   */
  | { kind: 'on-leave'; item: TodoItem }
  | {
      kind: 'checkin';
      item: TodoItem;
      credential: TodoCredential;
      /** 方式含 location 且有围栏：权限已授予时可零点击 */
      autoRunnable: boolean;
    }
  | { kind: 'checkout'; item: TodoItem }
  | { kind: 'done-in'; item: TodoItem; checkoutDue: boolean }
  | { kind: 'done-out'; item: TodoItem }
  | { kind: 'waiting'; item: TodoItem }
  | { kind: 'closed'; item: TodoItem }
  | { kind: 'nothing'; item: null };

export function isActivePhase(phase: CheckinPhase): boolean {
  return ACTIVE_PHASES.includes(phase);
}

/**
 * 单条 → 意图。
 *
 * 顺序即优先级：
 *  - `action` 由服务端判定（checkout > checkin），先信它；
 *  - 已经有签到记录 → 结果态，不再给「我要签到」；
 *  - 有签到 + 签退记录 → 已签退；
 *  - 未开放 → 等待；已结束 → 关闭。
 */
export function intentOf(item: TodoItem): FocusIntent {
  /*
    请假优先：已经批了的假，不管 `action` 算出什么，都不催他签到。
    放在 auth 判定之前，是因为服务端在 onLeave 时已把 action 置 none，
    但老客户端/缓存里的 action 仍可能是 'checkin'。
  */
  if (item.onLeave && !item.myCheckin) return { kind: 'on-leave', item };
  if (item.action === 'checkout') {
    // 服务端只在「已签到 + 开了签退 + 签退窗口内」时给 checkout
    return { kind: 'checkout', item };
  }
  if (item.action === 'checkin') {
    return {
      kind: 'checkin',
      item,
      credential: item.requires ?? 'manual',
      autoRunnable: item.autoRunnable,
    };
  }
  if (item.myCheckin && item.myCheckout) return { kind: 'done-out', item };
  if (item.myCheckin) return { kind: 'done-in', item, checkoutDue: false };
  if (item.phase === 'before') return { kind: 'waiting', item };
  if (item.phase === 'ended' || item.phase === 'checkout') return { kind: 'closed', item };
  return { kind: 'nothing', item: null };
}

export interface PickFocusOptions {
  /**
   * 「刚刚操作过的活动 id」—— 签到/签退提交成功后由调用方钉住。
   *
   * ## 为什么需要这个
   *
   * 原来的降级阶梯把「还没开放的活动」（`phase === 'before'`）排在
   * 「我有记录的历史活动」之前。于是出现这个真实场景：
   *
   *   晚自习 21:00 结束 → 我 21:02 签退成功 → 快照刷新
   *   → 晚自习变成 done-out（action='none'）
   *   → 明天的课是 phase='before'
   *   → pickFocus 一路走到第 3 级，返回「明天 08:00 开签」倒计时
   *
   * 结果就是**一签退就被弹走**，学生根本看不到自己到底签退成功没有。
   * 打卡这件事，"我刚做完的那一下结果"永远比"下一场什么时候"更该占据屏幕。
   *
   * ## 优先级怎么排
   *
   * pinned 仍然**让位于真实动作**（第 1 级）：如果此刻另一个活动正开着
   * 并且我还没签，跳过去是对的。只有「没有该做的事」时，pinned 才生效。
   */
  pinnedId?: string | null;
}

/**
 * 整份快照 → 唯一的结论。
 *
 * 降级阶梯（三级降级：对象卡 → 等待 → 一行入口）：
 *  1. 有该做的动作（签到/签退）—— 服务端已按「checkout > checkin > late」排好序，取第 1 条；
 *  2. **刚操作过的那个活动** → 结果态（有 `pinnedId` 时）；
 *  3. 窗口还开着的活动里我已经签过 → 结果态（比「下一场几点开」更相关）；
 *  4. 有还没开放的活动 → 等待态 + 倒计时，到点自动翻面；
 *  5. 只剩历史（已签退 / 已结束）→ 结果态 / 关闭态；
 *  6. 真的一条都没有 → `nothing`（不渲染列表，只留一行折叠入口）。
 */
export function pickFocus(
  items: readonly TodoItem[],
  options: PickFocusOptions = {},
): FocusIntent {
  // 1. 该做的事优先，pinned 也不能挡
  for (const item of items) {
    if (item.action !== 'none') return intentOf(item);
  }

  // 2. 刚操作过的活动：留在它的结果态，别被下一场倒计时抢走
  const pinnedId = options.pinnedId ?? null;
  if (pinnedId) {
    const pinned = items.find((item) => item.activityId === pinnedId);
    if (pinned) {
      const intent = intentOf(pinned);
      // 只有「有内容可展示」才 pin；'nothing' 说明这条已经没意义了，往下走
      if (intent.kind !== 'nothing') return intent;
    }
  }

  // 3. 窗口还开着的活动里我已经签过（含已签退：签退后仍留在该活动看结果）
  const mineActive = items.find(
    (item) => Boolean(item.myCheckin) && isActivePhase(item.phase),
  );
  if (mineActive) return intentOf(mineActive);

  // 4. 还没开放的活动
  const upcoming = items.find((item) => item.phase === 'before');
  if (upcoming) return intentOf(upcoming);

  // 5. 只剩历史
  const mineAny = items.find((item) => Boolean(item.myCheckin));
  if (mineAny) return intentOf(mineAny);

  const checkout = items.find((item) => Boolean(item.myCheckout));
  if (checkout) return intentOf(checkout);

  const ended = items.find((item) => item.phase === 'ended');
  if (ended) return intentOf(ended);

  return { kind: 'nothing', item: null };
}

/**
 * 签到通道还剩多少毫秒关闭（已关闭/时间无效 → null）。
 *
 * 必须用服务端下发的 `windows.checkinUntil`：开签退的活动在 `lateUntil`
 * 就关闭签到，不开签退的活动到 `checkoutEnd` 才关闭。拿 `endAt` 当截止
 * 会同时错两种场景（提前关 / 延后关）。老快照没有该字段时才退回 endAt。
 */
export function remainingMsOf(item: TodoItem | null, now: number): number | null {
  if (!item) return null;
  const raw = item.windows?.checkinUntil || item.endAt;
  const until = new Date(raw).getTime();
  if (!Number.isFinite(until)) return null;
  const left = until - now;
  return left > 0 ? left : null;
}

/**
 * 签到窗口开放时刻 = 开始时间 − 提前开放分钟数。
 * `windowMin` 来自活动详情；详情还没回来时不猜（返回 null，界面退回只显示开始时间）。
 */
export function openAtMsOf(item: TodoItem | null, windowMin: number | null): number | null {
  if (!item) return null;
  /* 服务端已经算好了精确边界（含策略），优先用它，避免本地重算出偏差 */
  const fromServer = item.windows?.openFrom ? new Date(item.windows.openFrom).getTime() : NaN;
  if (Number.isFinite(fromServer)) return fromServer;
  const start = new Date(item.startAt).getTime();
  if (!Number.isFinite(start)) return null;
  if (windowMin == null || !Number.isFinite(windowMin)) return null;
  return start - Math.max(0, windowMin) * 60_000;
}
