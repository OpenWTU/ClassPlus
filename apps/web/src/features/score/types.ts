/**
 * 积分模块的前端类型与展示口径。
 *
 * 形状全部对齐后端真实实现（apps/api/src/modules/score/score.service.ts、
 * settle.service.ts），不按文档猜字段：
 *  - `voided` 是后端算好的布尔（= voidedBy !== null），行还在、只是不再计入总分
 *  - 分录金额字段是 `delta`（可正可负），不是 points/score
 *  - `/score/me` 只返回 **有效** 分录（where voidedBy: null），要看作废行必须走
 *    `/score/ledger?sno=`（学生自动只返回自己，班委显式传 sno）
 */

export interface ScoreEntry {
  id: string;
  personSno: string;
  classCode: string;
  delta: number;
  category: string;
  reason: string;
  activityId: string | null;
  dedupeKey: string | null;
  voidedBy: string | null;
  voided: boolean;
  createdBy: string;
  createdAt: string;
}

/** GET /score/me */
export interface ScoreMeResponse {
  classCode: string;
  personSno: string;
  total: number;
  rank: number | null;
  ranked: number;
  entries: ScoreEntry[];
}

/** GET /score/ledger */
export interface ScoreLedgerResponse {
  items: ScoreEntry[];
  total: number;
  page: number;
  size: number;
  /** self = 只能看自己；class = 班委/班长视角，看全班 */
  scope: 'self' | 'class';
}

/** GET /activities/:id/settle-preview */
export interface SettleSummary {
  present: number;
  late: number;
  early: number;
  absent: number;
  leave: number;
  total: number;
}

export interface SettlePlanItem {
  sno: string;
  name: string;
  category: string;
  delta: number;
  reason: string;
}

export interface SettlePreviewResponse {
  activityId: string;
  activityTitle: string;
  classCode: string;
  fingerprint: string;
  previousFingerprint: string;
  /** true = 按当前事实结算会和上次完全一致，真结算会被跳过 */
  skipped: boolean;
  settledAt: string | null;
  settleVersion: number;
  summary: SettleSummary;
  planned: number;
  items: SettlePlanItem[];
}

/** POST /activities/:id/settle */
export interface SettleResultResponse {
  activityId: string;
  skipped: boolean;
  reason?: string;
  fingerprint: string;
  created: number;
  planned: number;
  deduped?: number;
  summary: SettleSummary;
  settleVersion: number;
  settledAt: string | null;
}

/** GET /activities（结算选活动时只取这几个字段） */
export interface ActivityOption {
  id: string;
  code: string;
  title: string;
  type: string;
  status: string;
  startAt: string;
  endAt: string;
}

/** 后端 settle.service 里真正会产出的类别码 + 手工录分常用类别 */
export const CATEGORY_LABEL: Record<string, string> = {
  present: '到场',
  late: '迟到',
  early: '早退',
  absent: '缺席',
  course: '课堂',
  event: '活动',
  selfstudy: '自习',
  discipline: '纪律',
  other: '其他',
  /* 旧站/历史结算写入的类别码，前端也要给中文，不能直接露英文 */
  selfstudy_full: '自习全程',
  selfstudy_late: '自习迟到',
  selfstudy_early: '自习早退',
  leave_exempt: '请假豁免',
  activity_bonus: '活动加分',
  manual_delta: '手工调整',
};

export function categoryLabel(code: string): string {
  return CATEGORY_LABEL[code] ?? code;
}

/** 手工录分的类别候选（category 后端只校验 1–24 长度，不限定枚举） */
export const MANUAL_CATEGORIES = ['course', 'event', 'selfstudy', 'discipline', 'other'] as const;

export interface TrendPoint {
  /** YYYY-MM-DD */
  date: string;
  /** 当日净变动 */
  delta: number;
  /** 截至当日的累计总分 */
  total: number;
}

/**
 * 按日期累计（默认后端按 createdAt desc 返回，这里自己按时间正序重排）。
 * 只看有效分录 → 末点即当前总分。
 */
export function buildTrend(entries: ScoreEntry[]): TrendPoint[] {
  const byDate = new Map<string, number>();
  for (const entry of entries) {
    if (entry.voided) continue;
    const created = new Date(entry.createdAt);
    if (Number.isNaN(created.getTime())) continue;
    // createdAt 是 UTC 的 ISO 串，直接 slice(0, 10) 会把东八区 00:00–08:00
    // 的变动记到前一天。按本地日期分桶，与界面显示的时间保持同一口径。
    const date = `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(
      created.getDate(),
    ).padStart(2, '0')}`;
    byDate.set(date, (byDate.get(date) ?? 0) + entry.delta);
  }
  const dates = [...byDate.keys()].sort();
  let acc = 0;
  return dates.map((date) => {
    const delta = byDate.get(date) ?? 0;
    acc += delta;
    return { date, delta, total: acc };
  });
}

/** 2026-12-01T09:30:00.000Z → 12-01 09:30（本地时区） */
/*
  时间格式化收拢到 `@/lib/datetime`。
  原来这里自带一份，且非法输入回退是"返回原串"，与别处的 `—` 不一致。
*/
export { formatDateTime } from '@/lib/datetime';

/** 3000 → 3000；1234 → 1,234 */
export function formatInt(n: number): string {
  return n.toLocaleString('zh-CN');
}

/** 正分带 +，负分带 -，0 不带符号 */
export function formatDelta(delta: number): string {
  if (delta > 0) return `+${delta}`;
  return String(delta);
}

export function deltaTone(delta: number): 'success' | 'danger' | 'neutral' {
  if (delta > 0) return 'success';
  if (delta < 0) return 'danger';
  return 'neutral';
}

/** `GET /score/settle-overview` 的一行 */
export interface SettleOverviewItem {
  activityId: string;
  title: string;
  status: string;
  category: string;
  startAt: string;
  endAt: string;
  /** 有没有结算过 */
  settled: boolean;
  settledAt: string | null;
  settleVersion: number;
  /** 有没有签到记录（没有的话结算产生不了分录） */
  hasRecords: boolean;
  counts: {
    present: number;
    late: number;
    early: number;
    leave: number;
    absent: number;
    out: number;
    roster: number;
  };
}

export interface SettleOverviewResponse {
  classCode: string;
  items: SettleOverviewItem[];
  summary: { total: number; settled: number; pending: number };
}
