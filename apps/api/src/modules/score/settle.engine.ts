import type { Prisma } from '@classplus/db';
import { MULTI_PENALTY_DISCOUNT, SCORE_DEFAULTS } from '@classplus/shared';
import { sha256 } from '../../common/crypto';

/**
 * 积分结算纯规则引擎（零 IO，可离线单测）。
 *
 * 口径（按 category 分三套）：
 *   课程 course    ：到场 0 分 · 迟到/早退 -10 · 缺勤 -20
 *   自习 selfstudy ：签到 +3 分 · 迟到/早退 +1 · 缺勤不扣
 *   活动 event     ：eventPoints 自定义加分 · 迟到/早退 -10 · 缺勤 -20
 *   leave → 0 分（不写分录）。
 */

export type TagStatus = 'present' | 'late' | 'early' | 'absent' | 'leave';

export type Tag = {
  sno: string;
  name: string;
  status: TagStatus;
  late: boolean;
  early: boolean;
  missingOut: boolean;
};

export type PolicyView = {
  category: string;
  eventPoints: number;
  countAbsent: boolean;
  countLate: boolean;
  countEarly: boolean;
  absentPenalty: number;
  latePenalty: number;
  missingOutPenalty: number;
};

export type MetaView = {
  category: string;
  eventPoints: number;
  scoreEnabled: boolean;
  countAbsent: boolean;
  countLate: boolean;
  countEarly: boolean;
};

export type PlanItem = {
  sno: string;
  name: string;
  category: string;
  delta: number;
  reason: string;
};

export interface TagFacts {
  /** direction='in' 的签到记录（只保留 reviewStatus === 'approved' 的） */
  records: { personSno: string; displayName: string; status: string }[];
  /** 签退记录：学号 → 签退时刻（判断早退用） */
  outAt: Map<string, Date>;
  /** 已批准请假的人 */
  leaves: { personSno: string; personName: string }[];
  /** 本班在册成员 */
  members: { sno: string; name: string }[];
  endAt: Date;
  windowMin: number;
  allowCheckout: boolean;
}

const CATEGORIES = ['course', 'selfstudy', 'event'];

const int = (v: unknown, d: number, lo: number, hi: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : d;
  return Math.min(hi, Math.max(lo, n));
};

const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

/** 解析 Activity.scorePolicy（唯一权威的扣分值来源：ScoreMeta 没有 penalty 列） */
/**
 * 是否属于考勤计分活动。
 *
 * 只看 `checkinEnabled`，不能看 `type`：活动（event）同样可以开启签到，
 * 并按 `eventPoints` 给到场加分、按策略扣迟到/缺勤；报名活动用
 * `checkinEnabled=false` 区分。历史上按 `type==='event'` 排除，导致
 * 元旦等活动类签到已关闭却没有任何积分分录（也没有 score_meta）。
 */
export function isAttendanceScoredActivity(activity: { checkinEnabled: boolean }): boolean {
  return activity.checkinEnabled;
}

export function readPolicy(raw: Prisma.JsonValue | null): PolicyView {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const category = typeof o.category === 'string' && CATEGORIES.includes(o.category) ? o.category : 'course';
  const d = SCORE_DEFAULTS[category as keyof typeof SCORE_DEFAULTS] ?? SCORE_DEFAULTS.course;
  return {
    category,
    eventPoints: int(o.eventPoints, d.eventPoints, 0, 100),
    countAbsent: bool(o.countAbsent, true),
    countLate: bool(o.countLate, true),
    countEarly: bool(o.countEarly, true),
    // 活动 / 自习：不签到、不签退不扣分（历史配置里存着旧扣分值也按 0）
    absentPenalty:
      category === 'event' || category === 'selfstudy'
        ? 0
        : int(o.absentPenalty, d.absentPenalty, 0, 100),
    // 允许负数：负数即「迟到反而加分」（自习 +1）
    latePenalty: int(o.latePenalty, d.latePenalty, -100, 100),
    missingOutPenalty:
      category === 'event' || category === 'selfstudy'
        ? 0
        : int(o.missingOutPenalty, d.missingOutPenalty, 0, 100),
  };
}

/** 从活动 policy 里读「是否开签退」与窗口宽度 */
export function readCheckinShape(rawPolicy: Prisma.JsonValue | null | undefined): {
  allowCheckout: boolean;
  windowMin: number;
} {
  const rec =
    rawPolicy && typeof rawPolicy === 'object' && !Array.isArray(rawPolicy)
      ? (rawPolicy as Record<string, unknown>)
      : null;
  const allowCheckout = rec?.allowCheckout === true;
  const rawWindow = Number(rec?.windowMin);
  const windowMin = Number.isFinite(rawWindow) && rawWindow >= 0 ? rawWindow : 15;
  return { allowCheckout, windowMin };
}

/**
 * 纯函数：事实 → 每人一个 Tag。不碰数据库。
 * `collectTags`（单个活动）和 `overview`（批量）共用同一口径。
 */
export function tagsFrom(facts: TagFacts): Tag[] {
  const { records, outAt, leaves, members, endAt, windowMin, allowCheckout } = facts;
  const leaveSet = new Set(leaves.map((l) => l.personSno));
  const map = new Map<string, Tag>();
  const mkTag = (sno: string, name: string, status: TagStatus): Tag => ({
    sno,
    name,
    status: leaveSet.has(sno) ? 'leave' : status,
    late: false,
    early: false,
    missingOut: false,
  });

  for (const m of members) map.set(m.sno, mkTag(m.sno, m.name, 'absent'));

  const earlyFromMs = endAt.getTime() - windowMin * 60_000;

  for (const r of records) {
    const prev = map.get(r.personSno);
    if (r.status === 'absent') {
      map.set(r.personSno, mkTag(r.personSno, prev?.name ?? r.displayName, 'absent'));
      continue;
    }
    if (r.status === 'leave') {
      map.set(r.personSno, mkTag(r.personSno, prev?.name ?? r.displayName, 'leave'));
      continue;
    }

    const late = r.status === 'late';
    const out = outAt.get(r.personSno);
    const early = r.status === 'early' || (!!out && out.getTime() < earlyFromMs);
    const missingOut = !out && allowCheckout;
    const status: TagStatus = early ? 'early' : late ? 'late' : 'present';

    map.set(r.personSno, {
      sno: r.personSno,
      name: prev?.name ?? r.displayName,
      status: leaveSet.has(r.personSno) ? 'leave' : status,
      late,
      early: leaveSet.has(r.personSno) ? false : early,
      missingOut,
    });
  }
  for (const l of leaves) {
    if (!map.has(l.personSno)) map.set(l.personSno, mkTag(l.personSno, l.personName, 'leave'));
  }

  return [...map.values()].sort((a, b) => (a.sno < b.sno ? -1 : a.sno > b.sno ? 1 : 0));
}

/**
 * 唯一一处口径：(人, 考勤事实) → 分录。
 * 每人最多一条分录（合并计算），多异常项第二项起减免 MULTI_PENALTY_DISCOUNT。
 */
export function buildPlan(tags: Tag[], policy: PolicyView, meta: MetaView, activityTitle: string): PlanItem[] {
  const items: PlanItem[] = [];
  /** 活动 / 自习：没签到、没签退一律不扣分（即使调用方传入旧 policy / meta） */
  const noPenalty = policy.category === 'event' || policy.category === 'selfstudy';
  const absentPenalty = noPenalty ? 0 : policy.absentPenalty;
  const missingOutPenalty = noPenalty ? 0 : policy.missingOutPenalty;

  for (const t of tags) {
    if (t.status === 'leave') continue;

    if (t.status === 'absent') {
      if (!meta.countAbsent || absentPenalty <= 0) continue;
      items.push({
        sno: t.sno,
        name: t.name,
        category: 'absent',
        delta: -absentPenalty,
        reason: `「${activityTitle}」缺席 -${absentPenalty}`,
      });
      continue;
    }

    const late = t.late && meta.countLate;
    const early = t.early && meta.countEarly;
    let base = 0;
    let baseLabel = '';
    if (late || early) {
      base = -policy.latePenalty;
      baseLabel = early ? '早退' : '迟到';
    } else if (meta.scoreEnabled && meta.eventPoints > 0) {
      base = meta.eventPoints;
      baseLabel = '签到到场';
    }

    const deductions: { code: string; value: number }[] = [];
    const hadAbnormal = late || early;
    if (t.missingOut && meta.countEarly && missingOutPenalty > 0) {
      deductions.push({ code: 'missing_out', value: missingOutPenalty });
    }

    let delta = base;
    let discountNote = '';
    if (deductions.length === 1 && hadAbnormal) {
      const extra = Math.max(0, deductions[0].value - MULTI_PENALTY_DISCOUNT);
      delta -= extra;
      discountNote = `（缺签退与前项合并，第二项只减 ${MULTI_PENALTY_DISCOUNT}）`;
    } else {
      for (const d of deductions) delta -= d.value;
    }

    if (delta === 0 && !baseLabel && deductions.length === 0) continue;

    const parts: string[] = [];
    if (baseLabel) parts.push(`${baseLabel} ${base > 0 ? '+' : ''}${base}`);
    if (deductions.length === 1) {
      const d = deductions[0]!;
      parts.push(`缺签退 -${hadAbnormal ? Math.max(0, d.value - MULTI_PENALTY_DISCOUNT) : d.value}`);
    }

    const category = early ? 'early' : late ? 'late' : deductions.length ? 'missing_out' : 'present';

    items.push({
      sno: t.sno,
      name: t.name,
      category,
      delta,
      reason: `「${activityTitle}」${parts.join(' + ')} = ${delta > 0 ? '+' : ''}${delta}${discountNote}`,
    });
  }
  return items;
}

/** 幂等键：同一活动 + 同一人 + 同一规则码，永远只会有一条分录 */
export function dedupeKeyOf(activityId: bigint | string, sno: string, category: string): string {
  return `settle:${activityId}:${sno}:${category}`;
}

export function fingerprintOf(
  activity: { policy: Prisma.JsonValue | null; scorePolicy: Prisma.JsonValue | null },
  meta: MetaView,
  policy: PolicyView,
  tags: Tag[],
): string {
  const blob = JSON.stringify({
    policy: activity.policy ?? null,
    scorePolicy: activity.scorePolicy ?? null,
    meta,
    penalties: {
      absentPenalty: policy.absentPenalty,
      latePenalty: policy.latePenalty,
      missingOutPenalty: policy.missingOutPenalty,
      discount: MULTI_PENALTY_DISCOUNT,
    },
    tags: tags.map((t) => `${t.sno}|${t.status}|${t.late ? 1 : 0}${t.early ? 1 : 0}${t.missingOut ? 1 : 0}`),
  });
  return sha256(blob).slice(0, 64);
}

export function summarize(tags: Tag[]) {
  const s = { present: 0, late: 0, early: 0, absent: 0, leave: 0, total: tags.length };
  for (const t of tags) s[t.status] += 1;
  return s;
}
