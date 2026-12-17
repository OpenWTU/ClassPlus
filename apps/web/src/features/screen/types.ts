/**
 * 大屏域类型 —— 逐字段对齐 `docs/10-签到补齐契约.md` 第 4 节
 * `GET /api/activities/:id/live` 的返回结构。
 *
 * 与契约保持一致的地方：
 *  - `phase` 由服务端统一推导（before / checkin / late / checkout / ended），
 *    前端**不再自己算窗口**，只做展示与降级；
 *  - `token` / `expiresAt` / `payload` 三者同行返回，`payload` 就是二维码明文；
 *  - `stats` 里的 `pending`（待审）与 `revoked`（作废）是审查态，与签到态并列计数；
 *  - `recent` 只含 **已审批** 的最近记录，倒序，服务端最多给 8 条。
 *
 * 但服务端刚上线时字段可能缺失（灰度），所以这里的可选性由 `normalizeLive()` 兜底，
 * 组件拿到的永远是补全后的形状，不会因为 `undefined` 白屏。
 */

/** 相位：与后端 `phase` 一致 */
export type LivePhase = 'before' | 'checkin' | 'late' | 'checkout' | 'ended';

/** 大屏内嵌的活动摘要（不是完整 ActivityRow） */
export interface LiveActivity {
  id: string;
  title: string;
  status: string;
  startAt: string;
  endAt: string;
}

/** 统计口径见契约第 3、4 节：present/late 只统计已审批 */
export interface LiveStats {
  /** 已到（present，已审批） */
  present: number;
  /** 迟到（late，已审批） */
  late: number;
  /** 请假 */
  leave: number;
  /** 待审（reviewStatus = pending，单独计数） */
  pending: number;
  /** 已作废（revoked，回到 absent 但单独可见） */
  revoked: number;
  /** 未到 */
  absent: number;
  /** 应到 */
  total: number;
  /** 已签退 */
  out: number;
  /**
   * 未签退人数（应到但没签退 / 已签未退）。
   * 后端没给就是 0 —— 大屏按「0 就不显示」处理，不猜、不反算。
   */
  outMissing: number;
  /**
   * 未到名单（姓名）。后端 `/live` 后续版本可能补；现在没有就是空数组，
   * 大屏只显示「未到 N 人」，chips 区域自动留空。
   */
  absentNames: string[];
}

/** `recent` 的一行 */
export interface LiveRecentItem {
  personSno: string;
  displayName: string;
  status: string;
  method: string;
  /** 打卡时间（ISO） */
  at: string;
  /** 签到还是签退 */
  direction: 'in' | 'out';
}

/** 签退维度统计 */
export interface LiveCheckoutStats {
  out: number;
  early: number;
  missing: number;
}

/** `GET /activities/:id/live` 的原始返回 */
export interface LiveResponse {
  activity: LiveActivity;
  phase: LivePhase;
  windowSeconds: number;
  token: string;
  expiresAt: string;
  payload: string;
  stats: LiveStats;
  /** 签退维度（后端 live 接口给的） */
  checkout?: LiveCheckoutStats | null;
  recent: LiveRecentItem[];
  /** 静态签到口令（docs/11 A4：仅班委可见，用于投屏大字）；未开启口令签到时不返回 */
  passcode?: string | null;
}

/** 组件实际消费的形状（`normalizeLive` 的产物，字段一定存在） */
export interface LiveView {
  activity: LiveActivity;
  phase: LivePhase;
  windowSeconds: number;
  token: string;
  expiresAt: string;
  payload: string;
  stats: LiveStats;
  /** 签退维度（老版本接口没有，这里给零值兜底） */
  checkout: LiveCheckoutStats;
  recent: LiveRecentItem[];
  /** 空串 = 没配口令，大屏不渲染口令块 */
  passcode: string;
}

const PHASES: readonly LivePhase[] = ['before', 'checkin', 'late', 'checkout', 'ended'];

function num(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/**
 * 把服务端返回补成完整形状。
 * 目的只有一个：大屏是长时间挂着的展示页，任何字段抖动都不应该变成白屏或 NaN。
 */
export function normalizeLive(raw: LiveResponse | undefined, fallbackId: string): LiveView | null {
  if (!raw || typeof raw !== 'object') return null;

  const activity = recordOf(raw.activity);
  const stats = recordOf(raw.stats);
  const rawRecord = recordOf(raw);
  const total = num(stats.total);
  const present = num(stats.present);
  const late = num(stats.late);
  const leave = num(stats.leave);
  const pending = num(stats.pending);
  const revoked = num(stats.revoked);
  // 后端没给 absent 时按 total 反推，保证「未到」不出现 0 人的假象
  const absent = stats.absent === undefined ? Math.max(0, total - present - late - leave - pending) : num(stats.absent);

  const phase = PHASES.includes(raw.phase) ? raw.phase : 'checkin';

  const recentRaw = Array.isArray(raw.recent) ? raw.recent : [];

  // 未到名单：优先 stats.absentNames，其次顶层 absentNames（灰度期间两种都认）
  const absentNamesRaw = Array.isArray(stats.absentNames)
    ? (stats.absentNames as unknown[])
    : Array.isArray(rawRecord.absentNames)
      ? (rawRecord.absentNames as unknown[])
      : [];
  const absentNames = absentNamesRaw
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((name) => name.length > 0)
    .slice(0, 80);

  const passcode = typeof raw.passcode === 'string' ? raw.passcode.trim() : '';

  return {
    activity: {
      id: str(activity.id, fallbackId),
      title: str(activity.title, '未命名活动'),
      status: str(activity.status, 'open'),
      startAt: str(activity.startAt),
      endAt: str(activity.endAt),
    },
    phase,
    windowSeconds: Math.max(5, num(raw.windowSeconds, 30)),
    token: str(raw.token),
    expiresAt: str(raw.expiresAt),
    payload: str(raw.payload),
    stats: {
      present,
      late,
      leave,
      pending,
      revoked,
      absent,
      total,
      out: num(stats.out),
      outMissing: Math.max(0, num(stats.outMissing)),
      absentNames,
    },
    passcode,
    checkout: {
      out: num(recordOf(raw.checkout).out, num(recordOf(raw.stats).out, 0)),
      early: num(recordOf(raw.checkout).early, 0),
      missing: num(recordOf(raw.checkout).missing, 0),
    },
    recent: recentRaw.slice(0, 8).map((item) => {
      const row = recordOf(item);
      return {
        personSno: str(row.personSno),
        displayName: str(row.displayName, str(row.personSno, '同学')),
        status: str(row.status, 'present'),
        method: str(row.method, 'qr'),
        at: str(row.at),
        direction: row.direction === 'out' ? 'out' : 'in',
      };
    }),
  };
}
