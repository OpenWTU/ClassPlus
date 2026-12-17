import { BadRequestException, Injectable, NotFoundException, Logger } from '@nestjs/common';
import type { AuthContext } from '@classplus/shared';
import { MULTI_PENALTY_DISCOUNT, SCORE_DEFAULTS } from '@classplus/shared';
import type { Prisma } from '@classplus/db';
import { sha256 } from '../../common/crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { requireRank, resolveClassCode } from '../../common/access';

/**
 * 结算（契约 §5）。
 *
 * 口径（业务规则 2026-12-05，按 category 分三套）：
 *   课程 course    ：到场 0 分 · 迟到/早退 -10 · 缺勤 -20
 *   自习 selfstudy ：签到 +3 分 · 迟到/早退 +1 · 缺勤不扣
 *   活动 event     ：eventPoints 自定义加分 · 迟到/早退 -10 · 缺勤 -20
 *   present → +eventPoints；late/early → -latePenalty；absent → -absentPenalty（均看开关）；
 *   leave → 0 分（不写分录）。
 *
 * early（早退）= 有签到记录、且签退时间**早于活动 endAt**。只有 'in' 判不出早退，
 * 所以 collectTags 同时读 'out'；没有签退记录不算早退（缺签退是另一条规则，暂未计分）。
 * 幂等：dedupeKey = settle:<activityId>:<sno>:<category>，createMany({skipDuplicates}) 兜底。
 * 跳过：结算前算指纹（活动 policy/scorePolicy + ScoreMeta 策略 + 签到结果摘要），
 *      与 ScoreMeta.settleFingerprint 相同即 skipped，不写库。
 */

type TagStatus = 'present' | 'late' | 'early' | 'absent' | 'leave';

/**
 * 一个人的考勤事实。`status` 是展示用的主状态（互斥），
 * 而 late/early/missingOut 是可以**同时成立**的附加标志：
 * 「既迟到又没签退」就是 late=true 且 missingOut=true。
 * 单一 status 表达不了这种组合，所以计分改用标志位。
 */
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

type PlanItem = { sno: string; name: string; category: string; delta: number; reason: string };

const CATEGORIES = ['course', 'selfstudy', 'event'];

const int = (v: unknown, d: number, lo: number, hi: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : d;
  return Math.min(hi, Math.max(lo, n));
};
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

/** 解析 Activity.scorePolicy（唯一权威的扣分值来源：ScoreMeta 没有 penalty 列）
 *  导出给离线单测/校准脚本使用；口径只此一处。 */
export function readPolicy(raw: Prisma.JsonValue | null): PolicyView {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const category = typeof o.category === 'string' && CATEGORIES.includes(o.category) ? o.category : 'course';
  const d = SCORE_DEFAULTS[category as keyof typeof SCORE_DEFAULTS] ?? SCORE_DEFAULTS.course;
  return {
    category,
    // 显式写了就用显式值，否则落到该 category 的默认（课程 0 / 自习 3 / 活动 0）
    eventPoints: int(o.eventPoints, d.eventPoints, 0, 100),
    countAbsent: bool(o.countAbsent, true),
    countLate: bool(o.countLate, true),
    countEarly: bool(o.countEarly, true),
    absentPenalty: int(o.absentPenalty, d.absentPenalty, 0, 100),
    // 允许负数：负数即「迟到反而加分」（自习 +1）
    latePenalty: int(o.latePenalty, d.latePenalty, -100, 100),
    missingOutPenalty: int(o.missingOutPenalty, d.missingOutPenalty, 0, 100),
  };
}

/**
 * 判定所需的最小事实集（纯数据，不含 IO）。
 *
 * 抽出来是为了让「结算」和「结算总览」共用同一套判定 —— 这两处曾经各写一遍，
 * 结果 `overview` 按 `record.status` 数人，`collectTags` 按时间算早退，
 * 同一个活动的「到场/早退」在总览和结算里能给出不同数字。
 */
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

/**
 * 纯函数：事实 → 每人一个 Tag。**不碰数据库**。
 *
 * `collectTags`（单个活动）和 `overview`（批量）都调它，口径只有这一份。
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

  // 名单成员默认缺席（签到明细只给「有记录」的人）
  for (const m of members) map.set(m.sno, mkTag(m.sno, m.name, 'absent'));

  /**
   * 早退基准必须和**签退窗口**对齐，不能直接用 endAt（2026-12-06 修）。
   * 签退窗口是 [endAt − W, endAt + W]，系统从 endAt − W 就允许签退，
   * 这段是合理提前量。原来拿 endAt 当基准，窗口一开就签退的人全被判早退。
   */
  const earlyFromMs = endAt.getTime() - windowMin * 60_000;

  for (const r of records) {
    const prev = map.get(r.personSno);
    /**
     * 班委手工改判的「缺勤」必须真的按缺勤算。
     * 原来主状态写成 `early ? 'early' : late ? 'late' : 'present'`，
     * 任何非 late/early 的记录都被归成 present，缺勤扣分永远发不出来。
     */
    if (r.status === 'absent') {
      map.set(r.personSno, mkTag(r.personSno, prev?.name ?? r.displayName, 'absent'));
      continue;
    }

    /**
     * 考勤记录本身就标成 `leave` 的，也必须按请假算（0 分）。
     *
     * 这一档原来被漏掉：`absent` 单独处理，`late`/`early` 单独判，
     * **其余全部落到 `present`** —— 于是班委把某人记成「请假」之后，
     * 结算却给他加了到场分。实测就是这条：12-13 下午自习，
     * `checkin_record.status='leave'`，`score_entry` 却是 `present +3`。
     */
    if (r.status === 'leave') {
      map.set(r.personSno, mkTag(r.personSno, prev?.name ?? r.displayName, 'leave'));
      continue;
    }

    const late = r.status === 'late';
    const out = outAt.get(r.personSno);
    // 班委手工改判可以直接把签到状态标成 early（此时不一定有签退记录）；
    // 与按签退时刻判出的早退一样对待，否则会被下面的回退分支算成 present。
    const early = r.status === 'early' || (!!out && out.getTime() < earlyFromMs);
    // 缺签退：有签到、活动允许签退、但完全没有签退记录
    const missingOut = !out && allowCheckout;

    // 主状态只用于展示：早退优先于迟到（两者扣分相同），缺签退不改变主状态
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

/** 从活动 policy 里读「是否开签退」与窗口宽度 */
function readCheckinShape(rawPolicy: Prisma.JsonValue | null | undefined): {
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

/** 只读结算事实所需的 Prisma 能力；PrismaService 与事务客户端都满足 */
type TagDb = Pick<PrismaService, 'checkinRecord' | 'orgUnit' | 'leaveRequest' | 'membership'>;

/** 把签到/名单判成每人一个状态；leave 优先（已批假即使有签到记录也算 leave） */
async function collectTags(
  prisma: TagDb,
  activity: { id: bigint; classCode: string; startAt: Date; endAt: Date; policy?: Prisma.JsonValue | null },
): Promise<Tag[]> {
  const { allowCheckout, windowMin } = readCheckinShape(activity.policy);
  const [records, checkouts, unit, leaves] = await Promise.all([
    prisma.checkinRecord.findMany({
      where: { activityId: activity.id, direction: 'in', reviewStatus: 'approved' },
      select: { personSno: true, displayName: true, status: true },
    }),
    prisma.checkinRecord.findMany({
      where: { activityId: activity.id, direction: 'out', reviewStatus: 'approved' },
      select: { personSno: true, checkedAt: true },
    }),
    prisma.orgUnit.findUnique({ where: { code: activity.classCode }, select: { id: true } }),
    prisma.leaveRequest.findMany({
      where: {
        classCode: activity.classCode,
        status: 'approved',
        // 新数据按活动精确匹配；历史数据（activityId 为空）仍按时间段重叠
        OR: [
          { activityId: activity.id },
          { activityId: null, startAt: { lte: activity.endAt }, endAt: { gte: activity.startAt } },
        ],
      },
      select: { personSno: true, personName: true },
    }),
  ]);

  const members = unit
    ? await prisma.membership.findMany({
        where: { orgUnitId: unit.id, status: 'active', person: { status: 'active' } },
        include: { person: { select: { sno: true, name: true } } },
      })
    : [];

  return tagsFrom({
    records,
    outAt: new Map(checkouts.map((c) => [c.personSno, c.checkedAt])),
    leaves,
    members: members.map((m) => ({ sno: m.person.sno, name: m.person.name })),
    endAt: activity.endAt,
    windowMin,
    allowCheckout,
  });
}

/**
 * 唯一一处口径：(人, 考勤事实) → 分录。
 *
 * 计分模型（2026-12-05）：
 *   - 到场分：present/late/early 都有 `eventPoints`（课程 0、自习 3）；
 *     但迟到/早退时改用 `-latePenalty` 作为该状态的分值（课程 -10、自习 +1），
 *     也就是「迟到拿不到全分，只拿迟到档」。
 *   - 异常扣分：缺签退（`missingOutPenalty`，课程 10、自习 0）。
 *   - **多异常项优惠**：同时命中两项扣分（迟到/早退 + 缺签退）时，
 *     第二项起只额外扣 `MULTI_PENALTY_DISCOUNT`(5)，而不是全额。
 *     例：迟到 10 + 缺签退 10 → 实扣 15（10 + 10 - 5）。
 *
 * 每人最多一条分录（合并计算），避免同一场活动在同一个人名下刷出多条流水。
 */
export function buildPlan(tags: Tag[], policy: PolicyView, meta: MetaView, activityTitle: string): PlanItem[] {
  const items: PlanItem[] = [];

  for (const t of tags) {
    if (t.status === 'leave') continue; // 请假：0 分，不写分录

    // 缺勤：独立一支，不叠加任何到场分
    if (t.status === 'absent') {
      if (!meta.countAbsent || policy.absentPenalty <= 0) continue;
      items.push({
        sno: t.sno,
        name: t.name,
        category: 'absent',
        delta: -policy.absentPenalty,
        reason: `「${activityTitle}」缺席 -${policy.absentPenalty}`,
      });
      continue;
    }

    // ---- 到场分 ----
    // 迟到/早退走「迟到档」分值：课程 -latePenalty = -10，自习 -(-1) = +1。
    // 两个开关分别生效：关闭其中一项时，另一项仍应计分，不能被一起吞掉。
    const late = t.late && meta.countLate;
    const early = t.early && meta.countEarly;
    let base = 0;
    let baseLabel = '';
    if (late || early) {
      base = -policy.latePenalty;
      baseLabel = early ? '早退' : '迟到';
    } else {
      if (!meta.scoreEnabled || meta.eventPoints <= 0) base = 0;
      else {
        base = meta.eventPoints;
        baseLabel = '签到到场';
      }
    }

    // ---- 组合扣分 ----
    // 只有「迟到/早退」和「缺签退」能同时成立，最多两项
    const deductions: { code: string; value: number }[] = [];
    // 只有实际计入的异常才构成「组合扣分」；被开关关闭的异常不能替缺签退减免
    const hadAbnormal = late || early;
    if (t.missingOut && meta.countEarly && policy.missingOutPenalty > 0) {
      deductions.push({ code: 'missing_out', value: policy.missingOutPenalty });
    }

    let delta = base;
    let discountNote = '';
    if (deductions.length === 1 && hadAbnormal) {
      // 两项异常：第二项按减免后的 5 分扣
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
    /**
     * 必须把 late/early/missingOut 一起纳入指纹。
     * 只看 `status` 会漏掉「补签退」这件事：某人先前缺签退，后来补签，
     * 主状态一直是 present，指纹不变 → 结算被判定「未变化」而跳过，分数永远不更新。
     */
    tags: tags.map((t) => `${t.sno}|${t.status}|${t.late ? 1 : 0}${t.early ? 1 : 0}${t.missingOut ? 1 : 0}`),
  });
  return sha256(blob).slice(0, 64);
}

function summarize(tags: Tag[]) {
  const s = { present: 0, late: 0, early: 0, absent: 0, leave: 0, total: tags.length };
  for (const t of tags) s[t.status] += 1;
  return s;
}

@Injectable()
export class SettleService {
  private readonly log = new Logger('SettleService');

  constructor(private readonly prisma: PrismaService) {}

  private async loadActivity(activityId: bigint) {
    const activity = await this.prisma.activity.findUnique({ where: { id: activityId } });
    if (!activity) throw new NotFoundException({ code: 'activity_not_found', message: '活动不存在' });
    return activity;
  }

  private async readMeta(activityId: bigint, policy: PolicyView, classCode: string, create: boolean) {
    const found = await this.prisma.scoreMeta.findUnique({ where: { activityId } });
    if (found) return found;
    if (!create) return null;
    /**
     * 用 upsert 而不是 create。
     *
     * `activityId` 上有唯一约束，而这里是在事务外调用的：同一活动并发首次结算
     * （比如连续两次代签都触发 `settleAuto`）时，第二个会撞 P2002 ——
     * 自动结算把它吞成「失败」，手动结算则直接给班委回 500。
     */
    return this.prisma.scoreMeta.upsert({
      where: { activityId },
      create: {
        activityId,
        classCode,
        category: policy.category,
        eventPoints: policy.eventPoints,
        scoreEnabled: true,
        countAbsent: policy.countAbsent,
        countLate: policy.countLate,
        countEarly: policy.countEarly,
      },
      update: {},
    });
  }

  private metaView(
    meta: { category: string; eventPoints: number; scoreEnabled: boolean; countAbsent: boolean; countLate: boolean; countEarly: boolean } | null,
    policy: PolicyView,
  ): MetaView {
    if (!meta) {
      return {
        category: policy.category,
        eventPoints: policy.eventPoints,
        scoreEnabled: true,
        countAbsent: policy.countAbsent,
        countLate: policy.countLate,
        countEarly: policy.countEarly,
      };
    }
    return {
      category: meta.category,
      eventPoints: meta.eventPoints,
      scoreEnabled: meta.scoreEnabled,
      countAbsent: meta.countAbsent,
      countLate: meta.countLate,
      countEarly: meta.countEarly,
    };
  }

  /** GET /activities/:id/settle-preview —— 只算不写 */
  /**
   * 结算总览：一次列出本班所有**已结束**活动的结算状态。
   *
   * 为什么需要它：原来的入口是「积分页 → 去结算活动 → 下拉选一个 → 预览 → 确认」，
   * 五步，而且下拉里 20 多个活动分不清哪个结算过。结果就是线上 12 个已结束活动
   * 全部没结算，积分一条都没进账。
   *
   * 这里用聚合查询算出每个活动的到场分布，不跑 collectTags（那是逐人逐记录的，
   * 20 个活动一起跑会很慢）；真正的口径校验仍然由 preview/settle 负责。
   */
  async overview(rawClassCode: string | undefined, ctx: AuthContext) {
    const classCode = resolveClassCode(ctx, rawClassCode);
    requireRank(ctx, classCode, 'class_officer');

    const activities = await this.prisma.activity.findMany({
      where: {
        classCode,
        // 只列已经结束的：还没结束的结算没有意义
        endAt: { lt: new Date() },
        status: { notIn: ['archived', 'cancelled'] },
        /**
         * 报名/活动类（`type='event'`）和没开签到的活动不参与考勤结算。
         * 它们混在结算中心里只会误导：点进去结算会把全班记缺勤。
         */
        type: { not: 'event' },
        checkinEnabled: true,
      },
      orderBy: { endAt: 'desc' },
      select: {
        id: true,
        title: true,
        status: true,
        endAt: true,
        startAt: true,
        scorePolicy: true,
        // 判定早退/缺签退要 policy：不同活动的窗口和是否开签退都不一样
        policy: true,
      },
      take: 200,
    });
    if (activities.length === 0) {
      return { classCode, items: [], summary: { total: 0, settled: 0, pending: 0 } };
    }

    const ids = activities.map((a) => a.id);

    /**
     * 批量把「判定所需的事实」一次取齐，再逐个活动跑纯函数 `tagsFrom`。
     *
     * 原来这里用 `groupBy(['status','direction'])` 自己数人，和结算走的
     * `collectTags` 是两套逻辑：
     *   · 早退是按「签退时刻 < endAt − W」算出来的，库里没有 status='early'
     *     的记录，聚合那边 early 恒为 0，总览永远显示「早退 0 人」；
     *   · 手工改判的 absent 记录原来会被算成 present，总览和结算一起错。
     * 现在两边共用 `tagsFrom`，口径只有一份。查询次数是固定的 5 次
     * （活动/记录/签退/名单/请假），不会随活动数增长。
     */
    const [metas, records, checkouts, members, leaveRows] = await Promise.all([
      this.prisma.scoreMeta.findMany({
        where: { activityId: { in: ids } },
        select: { activityId: true, settledAt: true, settleVersion: true, settleFingerprint: true },
      }),
      this.prisma.checkinRecord.findMany({
        where: { activityId: { in: ids }, direction: 'in', reviewStatus: 'approved' },
        select: { activityId: true, personSno: true, displayName: true, status: true },
      }),
      this.prisma.checkinRecord.findMany({
        where: { activityId: { in: ids }, direction: 'out', reviewStatus: 'approved' },
        select: { activityId: true, personSno: true, checkedAt: true },
      }),
      this.prisma.membership.findMany({
        where: { orgUnit: { code: classCode }, status: 'active', person: { status: 'active' } },
        include: { person: { select: { sno: true, name: true } } },
      }),
      /**
       * 一次取全本班已批请假，逐个活动在内存里匹配。
       *
       * 不能把「历史请假（activityId 为空）」的时间条件写进 where ——
       * where 里没有「当前活动」这个变量，只能拿 `new Date()` 硬凑，
       * 那样所有历史活动都匹配不上过去的请假。取回来按各活动的时间段判。
       */
      this.prisma.leaveRequest.findMany({
        where: { classCode, status: 'approved' },
        select: { activityId: true, personSno: true, personName: true, startAt: true, endAt: true },
      }),
    ]);

    const metaOf = new Map(metas.map((m) => [String(m.activityId), m]));
    const roster = members.map((m) => ({ sno: m.person.sno, name: m.person.name }));
    const rosterCount = roster.length;

    const recordsOf = new Map<string, { personSno: string; displayName: string; status: string }[]>();
    for (const r of records) {
      const k = String(r.activityId);
      const list = recordsOf.get(k) ?? [];
      list.push({ personSno: r.personSno, displayName: r.displayName, status: r.status });
      recordsOf.set(k, list);
    }
    const outOf = new Map<string, Map<string, Date>>();
    for (const c of checkouts) {
      const k = String(c.activityId);
      const m = outOf.get(k) ?? new Map<string, Date>();
      m.set(c.personSno, c.checkedAt);
      outOf.set(k, m);
    }

    const items = activities.map((a) => {
      const key = String(a.id);
      const meta = metaOf.get(key);
      const { allowCheckout, windowMin } = readCheckinShape(a.policy);
      // 请假：优先按 activityId 精确匹配，历史的按时间段重叠
      const leaves = leaveRows.filter(
        (l) =>
          String(l.activityId) === key ||
          (l.activityId === null && l.startAt <= a.endAt && l.endAt >= a.startAt),
      );
      const tags = tagsFrom({
        records: recordsOf.get(key) ?? [],
        outAt: outOf.get(key) ?? new Map(),
        leaves: leaves.map((l) => ({ personSno: l.personSno, personName: l.personName })),
        members: roster,
        endAt: a.endAt,
        windowMin,
        allowCheckout,
      });

      let present = 0;
      let late = 0;
      let early = 0;
      let leave = 0;
      let absent = 0;
      for (const t of tags) {
        if (t.status === 'leave') leave += 1;
        else if (t.status === 'absent') absent += 1;
        else {
          if (t.early) early += 1;
          else if (t.late) late += 1;
          else present += 1;
        }
      }
      const outCount = (outOf.get(key) ?? new Map()).size;
      const policy = readPolicy(a.scorePolicy);

      return {
        activityId: key,
        title: a.title,
        status: a.status,
        category: policy.category,
        startAt: a.startAt,
        endAt: a.endAt,
        /** 有没有结算过（settledAt 为空就是没结算） */
        settled: Boolean(meta?.settledAt),
        settledAt: meta?.settledAt ?? null,
        settleVersion: meta?.settleVersion ?? 0,
        /** 签到记录是否已经有内容；一条都没有的活动结算也产生不了分录 */
        hasRecords: present + late + early + leave > 0,
        counts: { present, late, early, leave, absent, out: outCount, roster: rosterCount },
      };
    });

    const settled = items.filter((i) => i.settled).length;
    return {
      classCode,
      items,
      summary: { total: items.length, settled, pending: items.length - settled },
    };
  }

  /**
   * 把结算计划写成分录。**幂等且可重算**。
   *
   * 不能用 `createMany({ skipDuplicates: true })`：那样在
   * 「活动关闭已自动结算 → 班委事后补签退 → 重新结算」时，新分录会被静默丢弃 ——
   * 考勤明细已经显示「已签退」，积分却还是缺勤 −20，班委点多少次结算都不变。
   * 而「代签退无上限」唯一的使用场景恰好就是这个。
   *
   * 这里按 dedupeKey 逐条比对：
   *   不存在            → 创建
   *   存在且未作废       → 更新 delta/reason（真正重算）
   *   存在但已被作废     → 跳过（尊重班委的作废决定，不复活）
   */
  private async applyPlan(
    tx: Prisma.TransactionClient,
    activityId: bigint,
    classCode: string,
    items: PlanItem[],
    createdBy: string,
  ): Promise<{ created: number; updated: number; removed: number }> {
    const existing = await tx.scoreEntry.findMany({
      where: { activityId },
      select: { id: true, dedupeKey: true, voidedBy: true },
    });
    const byKey = new Map<string, { id: bigint; voidedBy: bigint | null }>();
    for (const row of existing) {
      if (row.dedupeKey) byKey.set(row.dedupeKey, { id: row.id, voidedBy: row.voidedBy });
    }

    const toCreate: Prisma.ScoreEntryCreateManyInput[] = [];
    let updated = 0;

    for (const it of items) {
      const key = dedupeKeyOf(activityId, it.sno, it.category);
      const prev = byKey.get(key);
      if (!prev) {
        toCreate.push({
          personSno: it.sno,
          classCode,
          delta: it.delta,
          category: it.category,
          reason: it.reason.slice(0, 255),
          activityId,
          dedupeKey: key,
          createdBy,
        });
        continue;
      }
      if (prev.voidedBy) continue;
      await tx.scoreEntry.update({
        where: { id: prev.id },
        data: { delta: it.delta, reason: it.reason.slice(0, 255) },
      });
      updated += 1;
    }

    if (toCreate.length > 0) await tx.scoreEntry.createMany({ data: toCreate });

    /**
     * 清掉「这次计划里没有、但库里还留着」的旧结算分录。
     *
     * 少了这一步会**重复扣分**：dedupeKey 含 category，一个人从「迟到」(course-late)
     * 变成「早退」(course-early)，或者补签退后变成正常出勤（压根没有分录），
     * 新 key 建一条、旧 key 那条还在 → 一次活动扣两次。
     * 例：活动关闭自动结算扣了迟到 −10，班委补签退后重算，总扣分变 −20。
     *
     * 只删 `settle:<activityId>:` 前缀的**自动/手动结算**分录：
     *   · 不动 `manual:`（班委手工加分）、`leave:`（请假抵扣）、`merge:`（历史合并）
     *   · 不动已作废的行（`voidedBy` 非空）—— 那是班委的明确决定
     *   · 被别的行通过 `voidedBy` 指向（豁免/替代）的行也跳过，避免留下悬空引用
     */
    const newKeys = new Set(items.map((it) => dedupeKeyOf(activityId, it.sno, it.category)));
    const stale = existing.filter(
      (row) =>
        row.dedupeKey !== null &&
        row.dedupeKey.startsWith(`settle:${activityId}:`) &&
        !newKeys.has(row.dedupeKey) &&
        row.voidedBy === null,
    );
    let removed = 0;
    if (stale.length > 0) {
      const referenced = await tx.scoreEntry.findMany({
        where: { voidedBy: { in: stale.map((row) => row.id) } },
        select: { voidedBy: true },
      });
      const keep = new Set(referenced.map((row) => String(row.voidedBy)));
      const deletable = stale.filter((row) => !keep.has(String(row.id))).map((row) => row.id);
      if (deletable.length > 0) {
        const res = await tx.scoreEntry.deleteMany({ where: { id: { in: deletable } } });
        removed = res.count;
      }
    }

    return { created: toCreate.length, updated, removed };
  }

  /**
   * 历史数据保护：活动已有积分分录、却没有 score_meta 记录时，说明这批分录
   * 是**旧站导入**的（dedupe_key 形如 `auto:selfstudy_full:83:2026000106:v0`），
   * 与本次结算要写的 `settle:83:2026000106:selfstudy_full` 不是同一个 key，
   * `createMany({skipDuplicates})` 挡不住 —— 直接结算会让分数翻倍。
   *
   * 所以遇到这种活动：补一条 score_meta 把它标记成「已结算」，然后返回跳过。
   * 真要重算，班委得先作废旧分录（那是显式动作，有审计）。
   */
  private async guardImported(
    activityId: bigint,
    classCode: string,
    policy: PolicyView,
  ): Promise<{ blocked: boolean; existing: number }> {
    const [meta, existing] = await Promise.all([
      this.prisma.scoreMeta.findUnique({ where: { activityId } }),
      this.prisma.scoreEntry.count({ where: { activityId, voidedBy: null } }),
    ]);
    /**
     * 不能用 settledAt 判断「是否是本服务结算过的」：本方法第一次遇到导入数据时
     * 正是要补一条 settledAt 非空的 meta 作为保护标记。第二次再结算时若因此放行，
     * 旧的 auto:* 历史分录还在，新的 settle:* 分录又会写入，分数直接翻倍。
     * 真正的原生结算一定写了非空 settleFingerprint，用指纹判断才可靠。
     */
    if (existing === 0 || meta?.settleFingerprint) return { blocked: false, existing };

    // 有分录但没结算标记 → 导入数据，补 meta 并锁住
    await this.prisma.scoreMeta.upsert({
      where: { activityId },
      create: {
        activityId,
        classCode,
        category: policy.category,
        eventPoints: policy.eventPoints,
        scoreEnabled: true,
        countAbsent: policy.countAbsent,
        countLate: policy.countLate,
        countEarly: policy.countEarly,
        settledAt: new Date(),
        settleVersion: 1,
        // 空指纹 = 不参与 skipped 判定，但 settledAt 存在就不会再自动结算
        settleFingerprint: '',
        updatedBy: 'system',
      },
      update: {},
    });
    return { blocked: true, existing };
  }

  /**
   * 系统自动结算：活动关闭时调用，不带用户上下文。
   *
   * 为什么要有它：原来结算只能靠班委在积分页手动点，而入口藏得深
   * （积分页 → 去结算活动 → 下拉选 → 预览 → 确认），线上 12 个已结束活动
   * 一个都没结算、积分一条没进账。活动结束就该自动落分。
   *
   * 幂等由 fingerprint 保证：签到没变化就跳过，所以重复调用安全。
   * 失败不抛出 —— 自动结算是锦上添花，不能因为它让关活动这个主流程报错。
   */
  /**
   * 把自动结算的失败原因存下来，供结算总览展示。
   *
   * 存 `platform_app_meta` 而不是给 `score_meta` 加列：只是排障信息，
   * 不值得为它做一次 schema 迁移；key 带 activityId，失败才写、成功即删。
   */
  private async recordSettleError(activityId: bigint, message: string): Promise<void> {
    const key = `settle:error:${activityId}`;
    await this.prisma.appMeta.upsert({
      where: { key },
      create: { key, value: { message: message.slice(0, 500), at: new Date().toISOString() } },
      update: { value: { message: message.slice(0, 500), at: new Date().toISOString() } },
    });
  }

  /** 结算成功时清掉上次的失败痕迹 */
  private async clearSettleError(activityId: bigint): Promise<void> {
    await this.prisma.appMeta.deleteMany({ where: { key: `settle:error:${activityId}` } });
  }

  /**
   * 只有「考勤类活动」才该结算。
   *
   * 踩过的坑：报名类活动（`type='event'`、`checkin_enabled=false`，
   * 比如「某学术年会报名」）也被自动结算，于是全班 31 人被记缺勤，
   * 一场就 −620，三场直接把这个班的总分从 +380 打到负数。
   *
   * 另外「一条签到记录都没有」的活动也不能结算 —— 那说明这场活动根本没启用签到，
   * 按名单全记缺勤是没有依据的惩罚。
   */
  private async assertAttendanceActivity(activity: {
    id: bigint;
    title: string;
    type: string;
    checkinEnabled: boolean;
  }): Promise<void> {
    if (activity.type === 'event' || !activity.checkinEnabled) {
      throw new BadRequestException({
        code: 'not_attendance_activity',
        message: `「${activity.title}」是报名/活动类，不参与考勤结算`,
      });
    }
    const records = await this.prisma.checkinRecord.count({ where: { activityId: activity.id } });
    if (records === 0) {
      throw new BadRequestException({
        code: 'no_checkin_records',
        message: `「${activity.title}」没有任何签到记录，无法结算`,
      });
    }
  }

  /**
   * 手动结算的时间/状态闸门。活动尚未结束就按名单结算，会把还没来的人记成缺勤；
   * 草稿、已取消、已归档的活动不应再产生新分录。
   */
  private assertSettleableNow(activity: { title: string; status: string; endAt: Date }): void {
    if (activity.status === 'draft' || activity.status === 'cancelled' || activity.status === 'archived') {
      throw new BadRequestException({
        code: 'activity_not_settleable',
        message: `「${activity.title}」当前状态不能结算`,
      });
    }
    // 已关闭的活动是班委显式结束的（可能提前下课），自动结算也会在关闭时立即跑，
    // 手动重算必须与它同口径；只有仍未关闭的活动才要求已过 endAt。
    if (activity.status !== 'closed' && activity.endAt.getTime() > Date.now()) {
      throw new BadRequestException({
        code: 'activity_not_ended',
        message: `「${activity.title}」还没结束，不能提前结算`,
      });
    }
  }

  async settleAuto(activityId: bigint): Promise<{ ok: boolean; created: number; skipped: boolean; reason?: string }> {
    try {
      const activity = await this.prisma.activity.findUnique({ where: { id: activityId } });
      if (!activity) return { ok: false, created: 0, skipped: false, reason: '活动不存在' };

      // 非考勤活动 / 零签到记录：静默跳过，别在 cron 里刷错误
      if (activity.type === 'event' || !activity.checkinEnabled) {
        return { ok: true, created: 0, skipped: true, reason: '非考勤活动' };
      }
      const recCount = await this.prisma.checkinRecord.count({ where: { activityId } });
      if (recCount === 0) {
        return { ok: true, created: 0, skipped: true, reason: '没有签到记录' };
      }

      const policy = readPolicy(activity.scorePolicy);

      // 导入的历史分录不能被重新结算覆盖（否则翻倍）
      const guard = await this.guardImported(activityId, activity.classCode, policy);
      if (guard.blocked) {
        return { ok: true, created: 0, skipped: true, reason: `已有 ${guard.existing} 条导入分录` };
      }

      // 先确保 meta 行存在，之后所有事实与计划都在拿到行锁后重新读取/计算
      await this.readMeta(activityId, policy, activity.classCode, true);
      const result = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM score_meta WHERE activity_id = ${activityId} FOR UPDATE`;
        const fresh = await tx.scoreMeta.findUnique({ where: { activityId } });
        if (!fresh) throw new NotFoundException({ code: 'score_meta_not_found', message: '积分设置不存在' });

        /**
         * 必须在行锁之后再读签到/请假事实并计算计划。
         * 若在事务外先算好，等待行锁期间事实可能已被另一个结算推进；
         * 本事务随后仍会用旧计划写库，把更新的事实回退成旧分数。
         */
        const freshActivity = await tx.activity.findUnique({ where: { id: activityId } });
        if (!freshActivity) throw new NotFoundException({ code: 'activity_not_found', message: '活动不存在' });
        const freshPolicy = readPolicy(freshActivity.scorePolicy);
        const meta = this.metaView(fresh, freshPolicy);
        const tags = await collectTags(tx, freshActivity);
        const fingerprint = fingerprintOf(freshActivity, meta, freshPolicy, tags);
        if (fresh.settleFingerprint && fresh.settleFingerprint === fingerprint) {
          return { created: 0, skipped: true, fingerprint, tags, version: fresh.settleVersion, settledAt: fresh.settledAt };
        }

        const items = buildPlan(tags, freshPolicy, meta, freshActivity.title);
        // 自动结算没有操作人；记成 system，方便事后区分
        const { created } = await this.applyPlan(tx, activityId, freshActivity.classCode, items, 'system');
        const updated = await tx.scoreMeta.update({
          where: { activityId },
          data: {
            settleFingerprint: fingerprint,
            settledAt: new Date(),
            settleVersion: { increment: 1 },
          },
        });
        return {
          created,
          skipped: false,
          fingerprint,
          tags,
          version: updated.settleVersion,
          settledAt: updated.settledAt,
        };
      });

      await this.clearSettleError(activityId).catch(() => {
        /* 清理排障信息失败不影响结算结果 */
      });
      return {
        ok: true,
        created: result.created,
        skipped: result.skipped,
        ...(result.skipped ? { reason: '无变化' } : {}),
      };
    } catch (err) {
      /**
       * 自动结算失败不影响关活动，但**必须留痕**。
       *
       * 原来这里是裸 `catch {}`：异常信息全丢，班委在结算中心只看到
       * 「未结算」，看不出是「还没跑」还是「跑失败了」，也没法报障。
       */
      const message = err instanceof Error ? err.message : String(err);
      this.log.error(`活动 ${activityId} 自动结算失败: ${message}`);
      await this.recordSettleError(activityId, message).catch(() => {
        /* 连错误都记不上就算了，日志里已经有 */
      });
      return { ok: false, created: 0, skipped: false, reason: `自动结算失败：${message}` };
    }
  }

  async preview(activityId: bigint, ctx: AuthContext) {
    const activity = await this.loadActivity(activityId);
    requireRank(ctx, activity.classCode, 'class_officer');
    await this.assertAttendanceActivity(activity);

    const policy = readPolicy(activity.scorePolicy);
    const metaRow = await this.readMeta(activityId, policy, activity.classCode, false);
    const meta = this.metaView(metaRow, policy);
    const tags = await collectTags(this.prisma, activity);
    const fingerprint = fingerprintOf(activity, meta, policy, tags);
    const items = buildPlan(tags, policy, meta, activity.title);

    return {
      activityId: String(activity.id),
      activityTitle: activity.title,
      classCode: activity.classCode,
      fingerprint,
      previousFingerprint: metaRow?.settleFingerprint ?? '',
      /** true 表示按当前事实结算会和上次一样，真结算会被跳过 */
      skipped: (metaRow?.settleFingerprint ?? '') === fingerprint && fingerprint !== '',
      settledAt: metaRow?.settledAt ?? null,
      settleVersion: metaRow?.settleVersion ?? 0,
      summary: summarize(tags),
      planned: items.length,
      items,
    };
  }

  /** POST /activities/:id/settle */
  async settle(activityId: bigint, ctx: AuthContext) {
    const activity = await this.loadActivity(activityId);
    requireRank(ctx, activity.classCode, 'class_officer');
    await this.assertAttendanceActivity(activity);
    this.assertSettleableNow(activity);

    const policy = readPolicy(activity.scorePolicy);

    // 导入的历史分录不能被重新结算覆盖（dedupe_key 不同，会翻倍）
    const guard = await this.guardImported(activityId, activity.classCode, policy);
    if (guard.blocked) {
      return {
        activityId: String(activity.id),
        skipped: true,
        reason: `该活动已有 ${guard.existing} 条导入的积分分录，为避免重复计分已跳过。如需重算请先作废旧分录。`,
        fingerprint: '',
        created: 0,
        planned: 0,
        summary: { present: 0, late: 0, early: 0, absent: 0, leave: 0 },
        settleVersion: 1,
        settledAt: new Date(),
      };
    }

    // 先确保 meta 行存在，后续事实/计划在行锁内重新读取，避免并发写回旧计划
    await this.readMeta(activityId, policy, activity.classCode, true);
    const result = await this.prisma.$transaction(async (tx) => {
      // 结算串行化：同一活动的并发结算只能有一个推进 settleVersion
      await tx.$queryRaw`SELECT id FROM score_meta WHERE activity_id = ${activityId} FOR UPDATE`;
      const fresh = await tx.scoreMeta.findUnique({ where: { activityId } });
      if (!fresh) throw new NotFoundException({ code: 'score_meta_not_found', message: '积分设置不存在' });

      const freshActivity = await tx.activity.findUnique({ where: { id: activityId } });
      if (!freshActivity) throw new NotFoundException({ code: 'activity_not_found', message: '活动不存在' });
      // 事务内复读活动状态：缩小了并发窗口，但 activity 行本身未加 FOR UPDATE，
      // 改状态事务仍可能在本读之后提交；如需绝对排他需统一锁序后再严格加锁。
      this.assertSettleableNow(freshActivity);
      const freshPolicy = readPolicy(freshActivity.scorePolicy);
      const meta = this.metaView(fresh, freshPolicy);
      const tags = await collectTags(tx, freshActivity);
      const fingerprint = fingerprintOf(freshActivity, meta, freshPolicy, tags);

      if (fresh.settleFingerprint && fresh.settleFingerprint === fingerprint) {
        return {
          skipped: true,
          fingerprint,
          tags,
          planned: 0,
          created: 0,
          updated: 0,
          removed: 0,
          version: fresh.settleVersion,
          settledAt: fresh.settledAt,
        };
      }

      const items = buildPlan(tags, freshPolicy, meta, freshActivity.title);
      const plan = await this.applyPlan(tx, activityId, freshActivity.classCode, items, ctx.user.sno);

      const updated = await tx.scoreMeta.update({
        where: { activityId },
        data: {
          settledAt: new Date(),
          settleFingerprint: fingerprint,
          settleVersion: { increment: 1 },
          updatedBy: ctx.user.sno,
        },
      });
      return {
        skipped: false,
        fingerprint,
        tags,
        planned: items.length,
        created: plan.created,
        updated: plan.updated,
        removed: plan.removed,
        version: updated.settleVersion,
        settledAt: updated.settledAt,
      };
    });

    return {
      activityId: String(activity.id),
      skipped: result.skipped,
      reason: result.skipped ? '活动配置与签到结果未变化，本次结算跳过' : undefined,
      fingerprint: result.fingerprint,
      created: result.created,
      /** 重算时被更新（delta/reason 变了）的分录数 */
      updated: result.updated,
      /** 重算时被清掉的陈旧分录（category 变了、已不再适用） */
      removed: result.removed,
      planned: result.planned,
      /** 已存在且内容未变，无需新建 */
      deduped: result.planned - result.created,
      summary: summarize(result.tags),
      settleVersion: result.version,
      settledAt: result.settledAt,
    };
  }
}

export type { PlanItem };
