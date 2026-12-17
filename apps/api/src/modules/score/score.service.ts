import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthContext } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { rankInClass, requireRank, resolveClassCode, visibleClassCodes } from '../../common/access';
import type { LedgerQuery, ScoreMeQuery } from './dto';

/**
 * 积分账本（契约 §5 上半）：分录只增不改；作废 = 写 voidedBy，不删行。
 * 「有效分录」的定义全库唯一一处：voidedBy IS NULL。
 */

type EntryRow = {
  id: bigint;
  personSno: string;
  classCode: string;
  delta: number;
  category: string;
  reason: string;
  activityId: bigint | null;
  dedupeKey: string | null;
  voidedBy: bigint | null;
  createdBy: string;
  createdAt: Date;
};

const sid = (v: bigint | null | undefined): string | null => (v === null || v === undefined ? null : String(v));

function mapEntry(e: EntryRow) {
  return {
    id: sid(e.id),
    personSno: e.personSno,
    classCode: e.classCode,
    delta: e.delta,
    category: e.category,
    reason: e.reason,
    activityId: sid(e.activityId),
    dedupeKey: e.dedupeKey,
    voidedBy: sid(e.voidedBy),
    /** true = 已作废（行还在，只是不再计入总分） */
    voided: e.voidedBy !== null,
    createdBy: e.createdBy,
    createdAt: e.createdAt,
  };
}

@Injectable()
export class ScoreService {
  constructor(private readonly prisma: PrismaService) {}

  /** GET /score/me —— 我的总分 + 逐笔来由 + 班内排名 */
  async me(q: ScoreMeQuery, ctx: AuthContext) {
    const classCode = resolveClassCode(ctx, q.classCode);
    const where = { classCode, personSno: ctx.user.sno, voidedBy: null };

    const [entries, agg, totals] = await Promise.all([
      this.prisma.scoreEntry.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
      }),
      this.prisma.scoreEntry.aggregate({ where, _sum: { delta: true } }),
      this.prisma.scoreEntry.groupBy({
        by: ['personSno'],
        where: { classCode, voidedBy: null },
        _sum: { delta: true },
      }),
    ]);

    const sorted = totals
      .map((t) => ({ sno: t.personSno, total: t._sum.delta ?? 0 }))
      .sort((a, b) => b.total - a.total || (a.sno < b.sno ? -1 : 1));
    const idx = sorted.findIndex((t) => t.sno === ctx.user.sno);

    return {
      classCode,
      personSno: ctx.user.sno,
      total: agg._sum.delta ?? 0,
      rank: idx >= 0 ? idx + 1 : null,
      ranked: sorted.length,
      entries: entries.map((e) => mapEntry(e as EntryRow)),
    };
  }

  /**
   * GET /score/ranking —— 班级排名。
   *
   * 权限在服务端裁剪（不是前端隐藏）：
   *   · 班委及以上：全班完整榜单
   *   · 同学：**自己 + 前面的 4 名**，共 5 人；
   *     自己本来就在前 5 名时直接给前 5 名
   *
   * 为什么不让前端逐页拉 ledger 聚合：那是 20 多次请求 + 把全班流水都发到
   * 浏览器，同学本来就不该看到别人的明细。这里只发名次和总分。
   */
  async ranking(q: { classCode?: string; limit?: number }, ctx: AuthContext) {
    const classCode = resolveClassCode(ctx, q.classCode);
    const rank = rankInClass(ctx, classCode);
    const canSeeAll = rank >= 2;

    const totals = await this.prisma.scoreEntry.groupBy({
      by: ['personSno'],
      where: { classCode, voidedBy: null },
      _sum: { delta: true },
    });

    const sorted = totals
      .map((t) => ({ sno: t.personSno, total: t._sum.delta ?? 0 }))
      .sort((a, b) => b.total - a.total || (a.sno < b.sno ? -1 : 1))
      // 名次必须在裁剪**之前**算好，否则第 15 名会被标成第 11 名
      .map((t, i) => ({ ...t, rank: i + 1 }));

    const myIdx = sorted.findIndex((t) => t.sno === ctx.user.sno);
    /** 一次展示几个人：自己 + 前面 4 名 */
    const windowSize = Math.min(Math.max(q.limit ?? 5, 2), 50);
    const myRank = myIdx >= 0 ? myIdx + 1 : null;

    let visible = sorted;
    if (!canSeeAll) {
      if (myRank === null) {
        // 还没有任何积分的人：给前 N 名做参照
        visible = sorted.slice(0, windowSize);
      } else if (myRank <= windowSize) {
        // 自己就在前 N：直接给前 N，不额外拼
        visible = sorted.slice(0, windowSize);
      } else {
        // 往前取 windowSize 个人，末位正好是自己
        visible = sorted.slice(myRank - windowSize, myRank);
      }
    }

    // 补名字：同学没有 /identity/persons 权限，名字只能由这里带出去
    const names = await this.prisma.person.findMany({
      where: { sno: { in: visible.map((v) => v.sno) } },
      select: { sno: true, name: true },
    });
    const nameOf = new Map(names.map((n) => [n.sno, n.name]));

    return {
      classCode,
      items: visible.map((v) => ({
        rank: v.rank,
        sno: v.sno,
        name: nameOf.get(v.sno) ?? v.sno,
        total: v.total,
        isMe: v.sno === ctx.user.sno,
      })),
      myRank,
      myTotal: myIdx >= 0 ? sorted[myIdx].total : 0,
      total: sorted.length,
      /** true 表示榜单被裁过（同学视角），前端据此显示说明 */
      // 自己排在前 N 时展示的也是前 N，只有实际少给了人才算被裁剪
      truncated: !canSeeAll && visible.length < sorted.length,
    };
  }

  /** GET /score/ledger —— 分录流水（含作废标记） */
  async ledger(q: LedgerQuery, ctx: AuthContext) {
    const codes = visibleClassCodes(ctx, q.classCode);
    /**
     * 判权必须按**被访问的那个班**，不能取多班最大值（2026-12-09 安全审查 M4）。
     *
     * ## 原来的漏洞
     *
     * `Math.max(...codes.map(rankInClass))` 在**不传 classCode** 时会取
     * 全部工作区的最高角色。账号在 A 班是班委、在 B 班是学生时：
     *
     *   GET /score/ledger?sno=<B班某人>        （不带 classCode）
     *   → codes = [A, B] → max = 2（A 班班委）
     *   → onlyMine = false → where 里 classCode in [A,B]、personSno = B班某人
     *   → **拿到 B 班任意人的全部分录**
     *
     * ## 现在的口径
     *
     * 把"能看全班的班"限定为**用户在其中确实是班委及以上**的那些班；
     * 一个这样的班都没有时，只能看自己。这样 A 班的权限再也辐射不到 B 班。
     */
    const officerCodes = (codes ?? []).filter((c) => rankInClass(ctx, c) >= 2);
    const onlyMine = codes !== null && officerCodes.length === 0;
    const scopeCodes = codes === null ? null : onlyMine ? codes : officerCodes;
    const sno = onlyMine ? ctx.user.sno : q.sno;

    const where = {
      ...(scopeCodes ? { classCode: { in: scopeCodes } } : {}),
      ...(sno ? { personSno: sno } : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.scoreEntry.count({ where }),
      this.prisma.scoreEntry.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.size,
        take: q.size,
      }),
    ]);

    return {
      items: rows.map((e) => mapEntry(e as EntryRow)),
      total,
      page: q.page,
      size: q.size,
      scope: onlyMine ? 'self' : 'class',
    };
  }

  /** POST /score/entries —— 手工录分，createdBy = 当前用户 sno */
  async manualEntry(
    body: { sno: string; delta: number; category: string; reason: string },
    rawClassCode: string | undefined,
    ctx: AuthContext,
  ) {
    const person = await this.prisma.person.findUnique({ where: { sno: body.sno } });
    if (!person) throw new NotFoundException({ code: 'person_not_found', message: `学号 ${body.sno} 不存在` });

    // classCode：显式参数 → 该人所在班
    let classCode = rawClassCode;
    if (!classCode) {
      const m = await this.prisma.membership.findFirst({
        where: { personId: person.id, status: 'active' },
        include: { orgUnit: { select: { code: true } } },
        orderBy: { id: 'asc' },
      });
      if (!m) throw new NotFoundException({ code: 'not_in_class', message: '该学号不在任何班级中' });
      classCode = m.orgUnit.code;
    }
    requireRank(ctx, classCode, 'class_officer');

    // 明确指定班级时，目标学号必须是该班在册成员；否则班委可给外班同学写本班分录
    const member = await this.prisma.membership.findFirst({
      where: { personId: person.id, status: 'active', orgUnit: { code: classCode } },
      select: { id: true },
    });
    if (!member) {
      throw new BadRequestException({ code: 'person_not_in_class', message: `${body.sno} 不在该班级` });
    }

    const entry = await this.prisma.scoreEntry.create({
      data: {
        personSno: body.sno,
        classCode,
        delta: body.delta,
        category: body.category,
        reason: body.reason,
        activityId: null,
        dedupeKey: null,
        createdBy: ctx.user.sno,
      },
    });
    return mapEntry(entry as EntryRow);
  }

  /** POST /score/entries/:id/void —— 作废：voidedBy = 该行自身 id，不删行 */
  async voidEntry(entryId: bigint, ctx: AuthContext) {
    const entry = await this.prisma.scoreEntry.findUnique({ where: { id: entryId } });
    if (!entry) throw new NotFoundException({ code: 'entry_not_found', message: '分录不存在' });
    requireRank(ctx, entry.classCode, 'class_officer');
    if (entry.voidedBy !== null) {
      throw new ConflictException({ code: 'already_voided', message: '该分录已作废（原始分录保留）' });
    }
    // 条件更新：并发两次作废只有一次生效，避免两次请求都返回“作废成功”
    const updated = await this.prisma.scoreEntry.updateMany({
      where: { id: entryId, voidedBy: null },
      data: { voidedBy: entry.id },
    });
    if (updated.count !== 1) {
      throw new ConflictException({ code: 'already_voided', message: '该分录已作废（原始分录保留）' });
    }
    const row = await this.prisma.scoreEntry.findUnique({ where: { id: entryId } });
    if (!row) throw new NotFoundException({ code: 'entry_not_found', message: '分录不存在' });
    return { ...mapEntry(row as EntryRow), note: '原始分录保留，已标记作废' };
  }

  /** 供其它域读某人某班总分（不对外暴露路由） */
  async totalOf(personSno: string, classCode: string) {
    const agg = await this.prisma.scoreEntry.aggregate({
      where: { personSno, classCode, voidedBy: null },
      _sum: { delta: true },
    });
    return agg._sum.delta ?? 0;
  }
}
