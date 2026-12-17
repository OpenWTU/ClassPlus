/**
 * 自助签到/签退的**共享门禁**。
 *
 * ## 为什么要有这个文件
 *
 * 全站只有三个地方能让用户自助打卡，但它们此前各自实现了一遍
 * 「现在能不能点、什么时候能签退、出错了说什么」：
 *
 *   · `/checkin` 首页          —— `useCheckinFocus`
 *   · 活动详情页                —— `SelfCheckinPanel`
 *   · 扫大屏码弹窗              —— `ScanCheckinDialog`
 *
 * 服务端一直是统一的（唯一接口 + `resolvePhase` / `evaluateFence` /
 * `credentialFor` 三个纯函数）。**分叉全在客户端**，而且已经出过两次事故，
 * 都是「同一件事写了两遍，改一处忘另一处」：
 *
 *   1. 围栏预判：服务端放宽了精度容差，首页仍在本地严格拦截 →
 *      全班 26 个学生首页签不了，点进活动页却能签；
 *   2. 学生视角圆心被服务端归零成 (0,0)，首页拿它算出 12323 公里 →
 *      一律提示「你在围栏外」。
 *
 * 这里把三样最容易分叉的东西收成唯一实现：
 *   · 窗口（`windowsOf`）—— 与服务端 `phaseWindows` 同一套公式
 *   · 闸门（`selfCheckinBlock`）—— 状态 / 只能找班委
 *   · 错误文案（`describeCheckinError`）—— 服务端 25 个 code 全覆盖
 *
 * 纯函数，不依赖 React，可单测。
 */

import type { ActivityDetail } from './types';
import { formatDistance } from './geo';

/**
 * 签到窗口默认宽度（分钟）。
 *
 * **与 `packages/shared` 里 `checkinPolicySchema.windowMin` 的 `.default(15)` 同源。**
 * 服务端序列化时若 policy 里没这个字段，客户端必须用同一个数，否则会出现
 * 「界面说还要等 15 分钟、服务端说已经开了」。
 */
export const DEFAULT_WINDOW_MIN = 15;

const MINUTE = 60_000;

/** 与 `checkin.phase.ts` 的 `phaseWindows` 逐项对应 */
export interface CheckinWindows {
  /** 签到开放（startAt − W） */
  openFrom: Date;
  /** 签到截止 / 签退开放（endAt − W） */
  lateUntil: Date;
  /** 签退关闭（endAt + W） */
  checkoutEnd: Date;
  /**
   * 还能不能签到，直到这一刻。
   *
   * 开签退 = max(min(startAt+W, endAt), lateUntil)（与服务端 `checkinDeadline()` 同源：
   * 短活动里 `lateUntil` 早于 `checkinEnd`，签到实际开到 `checkinEnd`）；
   * 不开签退 = `checkoutEnd`（补签窗口和签退窗口共用同一条结束边界）。
   */
  checkinUntil: Date;
  /** 活动结束 */
  endAt: Date;
  /** 实际使用的窗口宽度（分钟） */
  windowMin: number;
}

function windowMinOf(activity: ActivityDetail): number {
  const raw = activity.policy?.windowMin;
  const n = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_WINDOW_MIN;
  return n;
}

/**
 * 三条时间边界。**只有这一处实现。**
 *
 * 服务端口径（`checkin.phase.ts`）：
 *   openFrom    = startAt − W
 *   lateUntil   = endAt − W            ← 常规活动（时长 ≥ 2W）的签到截止/签退开始
 *   checkinEnd  = min(startAt + W, endAt)
 *   checkoutEnd = endAt + W
 *   checkinUntil = allowCheckout ? max(checkinEnd, lateUntil) : checkoutEnd
 *   checkoutOpenAt = allowCheckout ? checkinUntil : null
 *
 * 注意 `lateUntil` 的基准是 **endAt 而不是 startAt**：短期活动（不到 2W）
 * 里迟到段会退化成零长度，这是服务端既定行为，客户端不要"顺手修正"。
 * 但短活动里 `checkinEnd` 可能晚于 `lateUntil`，签到与签退开放都要用
 * `checkinDeadline()` 的 max 口径（见 `checkinUntil`/`checkoutOpenAt`）。
 */
export function windowsOf(activity: ActivityDetail): CheckinWindows {
  const windowMin = windowMinOf(activity);
  const span = windowMin * MINUTE;
  const start = new Date(activity.startAt).getTime();
  const end = new Date(activity.endAt).getTime();
  const lateUntil = new Date(end - span);
  const checkoutEnd = new Date(end + span);
  /**
   * 正常签到截止 `checkinEnd = min(startAt+W, endAt)`，与服务端
   * `phaseWindows().checkinEnd` 同源。短活动（时长 < 2W）里 `lateUntil`
   * 早于 `checkinEnd`，只取 `lateUntil` 会把签到截止提前，出现
   * 「页面说只能签退、服务端仍在 checkin/late 相位」的分叉。
   */
  const checkinEnd = new Date(Math.min(start + span, end));
  const allowCheckout = Boolean(activity.policy?.allowCheckout);
  return {
    openFrom: new Date(start - span),
    lateUntil,
    checkoutEnd,
    checkinUntil: allowCheckout
      ? new Date(Math.max(checkinEnd.getTime(), lateUntil.getTime()))
      : checkoutEnd,
    endAt: new Date(end),
    windowMin,
  };
}

/**
 * 签退按钮什么时候可点；没开签退返回 null。
 *
 * 与服务端 `resolvePhase()` + `phaseAllowsCheckout()` 同源：签退在
 * `checkinDeadline()`（签到截止）之后的下一毫秒才开放；短活动里是
 * `checkinEnd`（= endAt）而不是 `lateUntil`，所以这里不能直接用 `lateUntil`。
 */
export function checkoutOpenAt(activity: ActivityDetail): Date | null {
  if (!activity.policy?.allowCheckout) return null;
  return windowsOf(activity).checkinUntil;
}

/** 活动状态不允许签到时的原因文案（唯一一份） */
export const BLOCKED_MESSAGE: Record<string, string> = {
  draft: '活动尚未发布（草稿），暂不接受签到',
  paused: '签到已暂停，请联系班委',
  closed: '活动已结束，签到通道已关闭',
  cancelled: '活动已取消，不接受签到',
  archived: '活动已归档，不接受签到',
};

/**
 * 粗闸门：在走时间/围栏判断之前的"根本不该点"。
 *
 * 返回 `null` 表示可以继续；否则给一句给用户看的话。
 *
 * `manual` 分支是 2026-12-09 补的：`methods` 只开「班委代签」的活动，
 * 服务端 `credentialFor()` 会返回 `'manual'`，学生自助提交必然失败。
 * `/checkin` 首页早就有这个判断（显示「找班委代签」），
 * 而活动详情页没有 —— 它会渲染一颗点了必然报错的签到按钮。
 */
export type SelfCheckinBlock =
  | null
  | { kind: 'status'; message: string }
  | { kind: 'manual'; message: string };

export function selfCheckinBlock(activity: ActivityDetail): SelfCheckinBlock {
  if (!activity.checkinEnabled) {
    return { kind: 'status', message: '该活动只做报名，未开启签到' };
  }
  if (activity.status !== 'open') {
    return { kind: 'status', message: BLOCKED_MESSAGE[activity.status] ?? '当前不可签到' };
  }
  return credentialBlock(activity.policy?.methods);
}

/**
 * 只看 `methods` 的凭证闸门（服务端 `credentialFor` 的客户端镜像）。
 *
 * 三处都该用它：只开 `manual` 的活动，学生自己怎么点都不会成功。
 */
export function credentialBlock(methods: readonly string[] | undefined): SelfCheckinBlock {
  const list = methods ?? [];
  if (list.includes('qr') || list.includes('location')) return null;
  if (list.includes('manual')) {
    return { kind: 'manual', message: '这个活动只能由班委代签，找一下班委吧' };
  }
  return { kind: 'manual', message: '这个活动没有可用的自助签到方式，找班委代签' };
}

/* ========================================================================== */
/* 错误文案                                                                    */
/* ========================================================================== */

export type CheckinErrorTone =
  /** 普通失败：红 */
  | 'error'
  /** 通道关闭：中性 */
  | 'closed'
  /** 围栏外：需要重新定位，单独有条 */
  | 'outside';

export interface CheckinErrorText {
  title: string;
  message: string;
  tone: CheckinErrorTone;
}

export interface ErrorContext {
  /** 服务端没回 distM 时用本地预览值兜底 */
  distM?: number | null;
  radius?: number | null;
  /** 服务端原始文案，未知 code 时直接用它 */
  serverMessage?: string;
}

function num(value: unknown, fallback: number | null | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return typeof fallback === 'number' && Number.isFinite(fallback) ? fallback : null;
}

/**
 * `POST /activities/:id/checkin` 的 code → 文案。
 *
 * **覆盖 `checkin.service.ts` 里全部 25 个抛错点。** 此前首页只认 7 个、
 * 活动详情页只认 6 个，两头只有 2 个重叠 —— 同一个错误在两个页面说法不同，
 * 另外 19 个 code 只能落到「签到没提交成功」这种兜底句。
 */
export function describeCheckinError(
  code: string | undefined,
  details: Record<string, unknown> | null | undefined,
  ctx: ErrorContext = {},
): CheckinErrorText {
  const d = details ?? {};

  switch (code) {
    case 'fence_outside': {
      const distM = num(d.distM, ctx.distM);
      const radius = num(d.radius, ctx.radius);
      return {
        tone: 'outside',
        title: '你在围栏外',
        message: `距教室 ${formatDistance(distM)}，需在 ${formatDistance(radius)} 内。室内定位可能偏移，走到窗边或走廊等几秒再试。`,
      };
    }
    case 'location_required':
      return {
        tone: 'error',
        title: '该活动需要定位',
        message: '服务端没收到坐标：允许定位后重试，或联系班委代签。',
      };
    case 'credential_required':
      return {
        tone: 'error',
        title: '需要现场凭证',
        message: '这个活动要扫大屏二维码（可能还要同时定位），或找班委代签。',
      };
    case 'too_early':
    case 'window_closed':
      /* 这两个 code 服务端会带回具体时刻，直接用它的原文更有用 */
      return {
        tone: 'closed',
        title: '不在签到时段',
        message: ctx.serverMessage ?? '不在允许的时间段内，看一眼活动时间再试。',
      };
    case 'activity_not_open':
    case 'activity_dead':
      return {
        tone: 'closed',
        title: '活动不在可签到状态',
        message: '活动可能已暂停、结束或取消，联系班委确认。',
      };
    case 'checkin_disabled':
      return { tone: 'closed', title: '该活动未开启签到', message: '它可能只是报名活动。' };
    case 'checkout_disabled':
      return {
        tone: 'closed',
        title: '这个活动没开签退',
        message: '签到即完成，不需要再签退。',
      };
    case 'checkout_not_open':
      return {
        tone: 'closed',
        title: '签退还没开始',
        message: '等签到截止后再签退。',
      };
    case 'checkout_without_checkin':
    case 'not_checked_in':
      return {
        tone: 'error',
        title: '先签到才能签退',
        message: '你还没有有效的签到记录；来不及的话找班委补签。',
      };
    case 'already_recorded':
      return { tone: 'closed', title: '已经记过了', message: '这条记录已存在，不用重复提交。' };
    case 'not_in_roster':
      return {
        tone: 'error',
        title: '你不在应到名单里',
        message: '本次活动的名册没有你，找班委确认是不是走错班了。',
      };
    case 'person_left':
      return { tone: 'error', title: '账号已离班', message: '该学号已标记离班，无法签到。' };
    case 'person_not_found':
      return { tone: 'error', title: '学号不存在', message: '找班委核对学号。' };
    case 'token_expired':
      return {
        tone: 'error',
        title: '二维码已过期',
        message: '让班委刷新大屏二维码后再扫一次。',
      };
    case 'token_exhausted':
      return {
        tone: 'error',
        title: '二维码用完了',
        message: '这张码的使用次数已达上限，让班委刷新后再扫。',
      };
    case 'bad_token':
      return {
        tone: 'error',
        title: '二维码无效',
        message: '扫到的不是本活动的码，确认大屏上的二维码是最新的。',
      };
    case 'missing_user_token':
      return {
        tone: 'error',
        title: '缺少个人凭证',
        message: '请重新打开「我的签到码」再让班委扫。',
      };
    case 'self_reverse_scan':
      return {
        tone: 'error',
        title: '不能扫自己的码',
        message: '自己扫自己不生效，请把码给班委。',
      };
    case 'self_review':
      return { tone: 'error', title: '不能审批自己的记录', message: '请找其他班委处理这一条。' };
    case 'write_failed':
      return {
        tone: 'error',
        title: '没有写进去',
        message: '服务端保存失败，稍等几秒重试；连续失败请联系班委。',
      };
    default:
      return {
        tone: 'error',
        title: '签到没提交成功',
        message: ctx.serverMessage ?? '稍后重试，或联系班委。',
      };
  }
}
