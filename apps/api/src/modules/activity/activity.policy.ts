import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { checkinPolicySchema, resolveScorePolicy, scorePolicySchema } from '@classplus/shared';
import type { CheckinPolicy, ScorePolicy } from '@classplus/shared';

/**
 * 活动域的策略/编码/状态机纯函数集合。
 *
 * 约定：
 * - 库里 `Activity.policy` / `Activity.scorePolicy` 是 Json 列，可能为 null 或历史脏数据，
 *   读出来一律经这里归一化，保证对外形状永远带默认值（前端不用兜底）。
 * - PATCH 采用「深一层合并」：对象顶层 key 覆盖，缺省 key 保留旧值（口令不会被顺手清掉）。
 */

/** 口令字母表：去掉 0/O/1/I/L 这类易混字符，投屏念读不会听错 */
/** 活动编码里带班级前缀，方便运维按 code 反查 */
const CODE_MAX_LENGTH = 40;

/**
 * 标签映射的**唯一来源是 `@classplus/shared`**。
 * 这里只做再导出，避免调用方（mapper、service、测试）改 import 路径；
 * 新增状态请改 shared，不要在这里追加。
 */
export {
  ACTIVITY_STATUS_LABELS,
  CHECKIN_METHOD_LABELS,
  CHECKIN_STATUS_LABELS,
} from '@classplus/shared';

/**
 * 合法流转白名单（契约 §2）：
 *   draft→open→closed、open↔paused、任意→cancelled/archived。
 * paused→closed 额外放行：签到暂停后活动结束是现场常态，强制先恢复再关闭只会逼出脏数据。
 * 白名单之外一律 400（closed→open、draft→closed、cancelled→open 全部拒绝）。
 */
export const ACTIVITY_STATUS_FLOW: Record<string, readonly string[]> = {
  draft: ['open', 'cancelled', 'archived'],
  open: ['paused', 'closed', 'cancelled', 'archived'],
  paused: ['open', 'closed', 'cancelled', 'archived'],
  closed: ['open', 'cancelled', 'archived'],
  cancelled: ['archived'],
  archived: [],
};

/** 不再接受任何签到动作的状态（cancelled/archived 连班委代签都拒绝） */
export const DEAD_STATUSES: readonly string[] = ['cancelled', 'archived'];

/** 状态流转说明，用于 400 的 message（前端直接 toast） */
export const ACTIVITY_STATUS_MESSAGE: Record<string, string> = {
  draft: '活动尚未发布（草稿），暂不接受签到',
  open: '活动进行中',
  paused: '签到已暂停，请联系班委',
  closed: '活动已结束，签到已关闭',
  cancelled: '活动已取消，不接受签到',
  archived: '活动已归档，不接受签到',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 丢弃 undefined 的 key，避免 PATCH 里 `{passcode: undefined}` 把旧口令抹掉 */
function definedOnly(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * 归一化签到策略。
 *
 * ## 为什么不能"整体回退"（2026-12-09 数据审查 H3）
 *
 * 原来是 `safeParse(raw).success ? data : 全默认` —— **全有或全无**。
 * `checkinPolicySchema` 里任一字段越界（比如历史 fence.radius 低于当前 min），
 * 整份 policy 回退成 `{}` → 默认值，于是：
 *
 *   班委只改 `windowMin` → 历史 policy 里有个字段按新 schema 不合法
 *   → **fence 和 passcode 一起被静默清空**
 *   → 定位签到退化成"在哪儿都能签"，且没有任何日志
 *
 * PATCH 路径上不跑 `assertLocationNeedsFence`，所以连报错都没有。
 *
 * ## 现在：逐字段降级
 *
 * 每个字段单独 safeParse，坏的只丢那一个、落到该字段的默认值，
 * 其余字段保持原值。`fence` / `passcode` 这类"丢了就等于放开限制"的
 * 字段单独处理：坏掉时**保留原始值**而不是清空 —— 宁可留一个可疑的
 * 旧配置让人在界面上看到并修正，也不要悄悄把约束去掉。
 */
export function normalizeCheckinPolicy(raw: unknown): CheckinPolicy {
  const src = isRecord(raw) ? raw : {};
  const defaults = checkinPolicySchema.parse({});

  const out: Record<string, unknown> = {};

  const pick = <K extends keyof CheckinPolicy>(key: K, schema: { safeParse: (v: unknown) => { success: boolean; data?: unknown } }) => {
    if (src[key as string] === undefined) {
      out[key as string] = defaults[key];
      return;
    }
    const r = schema.safeParse(src[key as string]);
    out[key as string] = r.success ? r.data : defaults[key];
  };

  pick('windowMin', z.number().int().min(1).max(600));
  pick('methods', z.array(z.enum(['qr', 'location', 'manual', 'passcode'])));
  pick('allowCheckout', z.boolean());
  pick('enforceRoster', z.boolean());

  /**
   * 围栏：坏掉时**保留原值**，不清空。
   *
   * 清空 fence 等于把定位签到变成"随处可签"，这是安全降级，
   * 绝不能由一次无关的 PATCH 悄悄触发。保留旧值最坏是"配置看起来
   * 有点怪"，界面上还能看到并修正。
   */
  if (src.fence !== undefined) {
    const fence = z
      .object({ lat: z.number(), lng: z.number(), radius: z.number().int().min(1).max(100000) })
      .safeParse(src.fence);
    out.fence = fence.success ? fence.data : src.fence;
  } else {
    out.fence = defaults.fence;
  }

  /** 口令同理：原样透传（它不在 zod 里校验），绝不因别处出错被抹掉 */
  if (typeof src.passcode === 'string') out.passcode = src.passcode;

  // 未知字段一并带上，避免将来加字段时被这里吃掉
  for (const [k, v] of Object.entries(src)) {
    if (!(k in out)) out[k] = v;
  }

  return out as CheckinPolicy;
}

/** PATCH 合并签到策略：顶层 key 覆盖，未提交的 key 保持原值（尤其 passcode） */
export function mergeCheckinPolicy(current: unknown, patch: unknown): CheckinPolicy {
  return normalizeCheckinPolicy({ ...definedOnly(current), ...definedOnly(patch) });
}

/**
 * 归一化计分策略：显式值优先，缺失字段落到该 category 的默认值。
 * 必须在**写入时**调用（而不是只给 schema 一个静态 default），
 * 否则 '未设置' 和 '用户确实填了 0' 无法区分，按类别区分的默认分就永远不生效。
 */
export function normalizeScorePolicy(raw: unknown): ScorePolicy {
  return resolveScorePolicy(isRecord(raw) ? raw : {});
}

export function mergeScorePolicy(current: unknown, patch: unknown): ScorePolicy {
  return normalizeScorePolicy({ ...definedOnly(current), ...definedOnly(patch) });
}

/** 活动编码：`<classCode>-<yyyyMMddHHmm>-<4 位随机>`，截断到 40 字符 */
export function generateActivityCode(classCode: string, at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}` +
    `${pad(at.getHours())}${pad(at.getMinutes())}`;
  const suffix = randomBytes(2).toString('hex').toUpperCase();
  return `${classCode}-${stamp}-${suffix}`.slice(0, CODE_MAX_LENGTH);
}

/** 该状态是否还允许签到（只 open 允许自助签到） */
export function isCheckinOpen(status: string): boolean {
  return status === 'open';
}
