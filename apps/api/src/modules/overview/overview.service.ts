import { BadRequestException, Injectable } from '@nestjs/common';
import type { AuthContext } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { QUERY_LIMITS } from '../../common/query-limits';
import { ActivityRosterService } from '../activity/roster.service';
import { ActivityService } from '../activity/activity.service';
import { RISK_KIND_LABELS, riskKindLabel } from '../checkin/checkin.risk';
import { roleRank } from '@classplus/shared';
import { buildClassDigest } from './digest.helpers';
import type { DigestQuery, MeAttendanceQuery, OverviewQuery } from './overview.dto';

/** 总览里「最近活动 / 最近风险」各取几条（契约 A8 写死 5） */
const RECENT_LIMIT = 5;

/** 应到/实到算出来的到场率，4 位小数足够，别把浮点尾巴抖给前端 */
const round4 = (value: number) => Math.round(value * 10000) / 10000;

/** 上海时区（与课表/定时任务同一口径）今天 00:00（「今日签到/今日风险」的口径） */
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
function startOfToday(now: Date = new Date()): Date {
  /* 不依赖进程 TZ：服务器跑在 UTC 容器里时，本地零点会错成上海 08:00 */
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  return new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - SHANGHAI_OFFSET_MS,
  );
}

/**
 * 管理总览（契约 A8）与我的出勤率（契约 A9）。
 *
 * 为什么单独一个域：这两块是「跨活动聚合」，放进 activity 域会让活动 service
 * 里多出一堆与单活动无关的 count；放进 checkin 域又会让签到链路背一个它的
 * 页面级查询。独立模块也便于以后加 `/overview` 的其它卡片。
 *
 * 出勤率口径（两处共用、写死在这里）：
 *   分母 = `checkinEnabled=true` 且 `status in (open, closed)` 的活动 × active 名册人数
 *   分子 = 这些活动里 `direction='in'` 且 `reviewStatus='approved'` 的记录数
 * 待审记录**不算缺席**，单独计数（与旧站不变量一致）。
 */
@Injectable()
export class OverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activities: ActivityService,
    private readonly roster: ActivityRosterService,
  ) {}

  // ---------------------------------------------------------------- 管理总览

  async overview(query: OverviewQuery, ctx: AuthContext) {
    const classCode = query.classCode;
    this.activities.assertOfficer(classCode, ctx);

    const activityScope = await this.prisma.activity.findMany({
      take: QUERY_LIMITS.MAX_ACTIVITIES,
      where: { classCode },
      select: {
        id: true,
        code: true,
        title: true,
        type: true,
        status: true,
        startAt: true,
        endAt: true,
        checkinEnabled: true,
      },
      orderBy: [{ startAt: 'desc' }, { id: 'desc' }],
    });
    const roster = await this.roster.roster(classCode);

    const ids = activityScope.map((activity) => activity.id);
    const rosterSnos = roster.map((member) => member.sno);
    // 计入出勤率的活动：启用了签到且已开跑/已结束（草稿、暂停、取消、归档都不该进分母）
    const countedIds = activityScope
      .filter((activity) => activity.checkinEnabled && (activity.status === 'open' || activity.status === 'closed'))
      .map((activity) => activity.id);

    const dayStart = startOfToday();
    const hasIds = ids.length > 0;

    const [todayRecords, todayRisks, pendingReview, checkedTotal] = await Promise.all([
      hasIds
        ? this.prisma.checkinRecord.count({
            where: {
              activityId: { in: ids },
              direction: 'in',
              checkedAt: { gte: dayStart },
            },
          })
        : Promise.resolve(0),
      hasIds
        ? this.prisma.riskEvent.count({
            where: { activityId: { in: ids }, createdAt: { gte: dayStart } },
          })
        : Promise.resolve(0),
      hasIds
        ? this.prisma.checkinRecord.count({
            where: { activityId: { in: ids }, reviewStatus: 'pending' },
          })
        : Promise.resolve(0),
      countedIds.length > 0 && rosterSnos.length > 0
        ? this.prisma.checkinRecord.count({
            where: {
              activityId: { in: countedIds },
              personSno: { in: rosterSnos },
              direction: 'in',
              /* 「已签到场次」：approved 的 leave/absent 记录不算到场 */
              status: { in: ['present', 'late', 'early'] },
              reviewStatus: 'approved',
            },
          })
        : Promise.resolve(0),
    ]);

    const dueTotal = countedIds.length * rosterSnos.length;
    const attendanceRate = dueTotal > 0 ? round4(checkedTotal / dueTotal) : 0;

    // 最近活动：已按 startAt desc 取过，取前 5 条再补签到人数
    const recentActivities = activityScope.slice(0, RECENT_LIMIT);
    const recentIds = recentActivities.map((activity) => activity.id);
    const recentCounts = recentIds.length
      ? await this.prisma.checkinRecord.groupBy({
          by: ['activityId'],
          where: {
            activityId: { in: recentIds },
            direction: 'in',
            /* 与活动列表 checkinCount 同口径：只算真正到场的 approved 记录 */
            status: { in: ['present', 'late', 'early'] },
            reviewStatus: 'approved',
          },
          _count: { _all: true },
        })
      : [];
    const countBy = new Map(recentCounts.map((row) => [String(row.activityId), row._count._all]));

    // 最近风险：跨本班全部活动取最新 5 条
    const riskEvents = hasIds
      ? await this.prisma.riskEvent.findMany({
          where: { activityId: { in: ids } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: RECENT_LIMIT,
        })
      : [];
    const riskSnos = [...new Set(riskEvents.map((event) => event.personSno))];
    const riskPersons = riskSnos.length
      ? await this.prisma.person.findMany({
          where: { sno: { in: riskSnos } },
          select: { sno: true, name: true },
        })
      : [];
    const nameOf = new Map(riskPersons.map((person) => [person.sno, person.name]));
    const titleOf = new Map(activityScope.map((activity) => [String(activity.id), activity.title]));

    return {
      classCode,
      activitiesTotal: activityScope.length,
      activitiesActive: activityScope.filter((activity) => activity.status === 'open').length,
      todayRecords,
      todayRisks,
      pendingReview,
      attendanceRate,
      dueTotal,
      checkedTotal,
      /** 名册人数（总览卡片的「班级人数」，也是出勤率分母的一半） */
      totalMembers: rosterSnos.length,
      recentActivities: recentActivities.map((activity) => ({
        id: String(activity.id),
        code: activity.code,
        title: activity.title,
        type: activity.type,
        status: activity.status,
        startAt: activity.startAt,
        endAt: activity.endAt,
        checkinEnabled: activity.checkinEnabled,
        checkinCount: countBy.get(String(activity.id)) ?? 0,
        totalMembers: rosterSnos.length,
      })),
      recentRisks: riskEvents.map((event) => ({
        id: String(event.id),
        activityId: event.activityId ? String(event.activityId) : null,
        activityTitle: event.activityId ? (titleOf.get(String(event.activityId)) ?? null) : null,
        kind: event.kind,
        kindLabel: riskKindLabel(event.kind),
        level: event.level,
        personSno: event.personSno,
        personName: nameOf.get(event.personSno) ?? event.personSno,
        at: event.createdAt,
      })),
      /** kind → 中文标签（与 /activities/:id/risks 同一张表） */
      riskKindLabels: RISK_KIND_LABELS,
    };
  }

  // ---------------------------------------------------------------- 我的出勤率

  async meAttendance(query: MeAttendanceQuery, ctx: AuthContext) {
    const sno = ctx.user.sno;
    const classCodes: string[] = [];

    if (query.classCode) {
      this.activities.assertMember(query.classCode, ctx);
      classCodes.push(query.classCode);
    } else if (ctx.platform) {
      // 平台管理员没有「我属于哪个班」这一说，必须显式指定
      throw new BadRequestException({
        code: 'classCode_required',
        message: '平台账号查询出勤率需要指定 classCode',
      });
    } else {
      classCodes.push(...ctx.workspaces.map((workspace) => workspace.slug));
    }

    let total = 0;
    let present = 0;
    let late = 0;
    let leave = 0;
    let pending = 0;
    let attended = 0;

    for (const classCode of [...new Set(classCodes)]) {
      // 只有 active 在册的人才有「应到」；已退班的历史不应继续拉低出勤率
      const member = await this.roster.membership(classCode, sno);
      if (!member || member.status !== 'active') continue;

      const activities = await this.prisma.activity.findMany({
      take: QUERY_LIMITS.MAX_ACTIVITIES,
        where: { classCode, checkinEnabled: true, status: { in: ['open', 'closed'] } },
        select: { id: true, startAt: true, endAt: true },
      });
      if (activities.length === 0) continue;

      const activityIds = activities.map((activity) => activity.id);
      /** 有有效或待审签到记录的场次：请假不再重复占位（待审已单独计入 pending） */
      const recordedActivityIds = new Set<string>();

      total += activities.length;
      const records = await this.prisma.checkinRecord.findMany({
      take: QUERY_LIMITS.MAX_CHECKIN_RECORDS,
        where: {
          activityId: { in: activityIds },
          personSno: sno,
          direction: 'in',
        },
        select: { status: true, reviewStatus: true, activityId: true },
      });

      for (const record of records) {
        // rejected / revoked 等于没来，保留「按已批假计」的资格
        if (record.reviewStatus === 'rejected' || record.reviewStatus === 'revoked') continue;
        recordedActivityIds.add(String(record.activityId));
        // 待审：既不算到场也不算缺席
        if (record.reviewStatus === 'pending') {
          pending += 1;
          continue;
        }
        if (record.reviewStatus !== 'approved') continue;
        if (record.status === 'present' || record.status === 'early') {
          // early 与活动域统计同一口径，归入 present
          present += 1;
          attended += 1;
        } else if (record.status === 'late') {
          late += 1;
          attended += 1;
        } else if (record.status === 'leave') {
          leave += 1;
        }
      }

      /*
        已批假也要算进来 —— 与考勤/活动统计**同一口径**。
        原来这里只看签到记录（`status='leave'` 的记录几乎不存在），
        于是"我的出勤率"把请假的场次当成了缺席，学生看到自己被扣分。
        先请假后到场的：已在上面的 approvedSnos 里计为到场，不再重复算假。
      */
      const myLeaves = await this.prisma.leaveRequest.findMany({
      take: QUERY_LIMITS.MAX_LEAVE_REQUESTS,
        where: {
          personSno: sno,
          classCode,
          status: 'approved',
          OR: [
            { activityId: { in: activityIds } },
            /* 历史时段式请假：activityId 为空，下面按与每个活动的时间重叠精确展开 */
            { activityId: null },
          ],
        },
        select: { activityId: true, startAt: true, endAt: true },
      });
      const leaveActivities = new Set<string>();
      const activityIdSet = new Set(activityIds.map((id) => String(id)));
      for (const leave of myLeaves) {
        if (leave.activityId != null) {
          const id = String(leave.activityId);
          if (activityIdSet.has(id)) leaveActivities.add(id);
          continue;
        }
        for (const activity of activities) {
          /* 与 checkin.service 的时段请假判定同一口径（闭区间重叠） */
          if (leave.startAt <= activity.endAt && leave.endAt >= activity.startAt) {
            leaveActivities.add(String(activity.id));
          }
        }
      }
      for (const id of leaveActivities) {
        if (!recordedActivityIds.has(id)) leave += 1;
      }
    }

    return {
      total,
      attended,
      rate: total > 0 ? round4(attended / total) : 0,
      present,
      late,
      leave,
      absent: Math.max(0, total - attended - leave - pending),
      /** 待审场次（契约外补充：否则「待审」会被误读成缺席） */
      pending,
      /** 实际参与统计的班级（未传 classCode 时是所有 active 在册班） */
      classCodes: [...new Set(classCodes)],
    };
  }
  // ---------------------------------------------------------------- 周期复盘报告

  async digest(query: DigestQuery, ctx: AuthContext) {
    const classCode = query.classCode;
    this.activities.assertOfficer(classCode, ctx);

    const windowEnd = new Date();
    const windowStart = new Date(windowEnd.getTime() - query.days * 24 * 60 * 60 * 1000);

    const [roster, activities, scoreRows] = await Promise.all([
      this.roster.roster(classCode),
      this.prisma.activity.findMany({
        take: QUERY_LIMITS.MAX_ACTIVITIES,
        where: {
          classCode,
          startAt: { gte: windowStart, lte: windowEnd },
        },
        select: { id: true, startAt: true, checkinEnabled: true, status: true },
        orderBy: { startAt: 'asc' },
      }),
      this.prisma.scoreEntry.findMany({
        where: {
          classCode,
          createdAt: { gte: windowStart, lte: windowEnd },
        },
        select: { personSno: true, delta: true },
      }),
    ]);

    const activityIds = activities.map((a) => a.id);
    const [records, risks] = await Promise.all([
      activityIds.length > 0
        ? this.prisma.checkinRecord.findMany({
            take: QUERY_LIMITS.MAX_CHECKIN_RECORDS,
            where: {
              activityId: { in: activityIds },
              direction: 'in',
            },
            select: { activityId: true, personSno: true, status: true, reviewStatus: true },
          })
        : Promise.resolve([]),
      activityIds.length > 0
        ? this.prisma.riskEvent.findMany({
            where: {
              activityId: { in: activityIds },
              createdAt: { gte: windowStart, lte: windowEnd },
            },
            select: { createdAt: true },
          })
        : Promise.resolve([]),
    ]);

    return buildClassDigest({
      classCode,
      days: query.days,
      windowStart,
      windowEnd,
      roster: roster.map((m) => ({ sno: m.sno, name: m.name })),
      activities: activities.map((a) => ({
        id: String(a.id),
        startAt: a.startAt,
        checkinEnabled: a.checkinEnabled,
        status: a.status,
      })),
      records: records.map((r) => ({
        activityId: String(r.activityId),
        personSno: r.personSno,
        status: r.status,
        reviewStatus: r.reviewStatus,
      })),
      scores: scoreRows.map((s) => ({
        personSno: s.personSno,
        delta: Number(s.delta),
      })),
      risks,
    });
  }

  // ---------------------------------------------------------------- 跨班 / 辅导员驾驶舱

  async crossClass(ctx: AuthContext) {
    let targets: Array<{ code: string; name: string }> = [];

    if (ctx.platform) {
      const units = await this.prisma.orgUnit.findMany({
        where: { type: 'class', status: 'active' },
        select: { code: true, name: true },
        orderBy: { code: 'asc' },
        take: 40,
      });
      targets = units;
    } else {
      const managed = ctx.workspaces.filter((w) => roleRank(w.role) >= roleRank('class_officer'));
      targets = managed.map((w) => ({ code: w.slug || w.code, name: w.name || w.slug }));
    }

    if (targets.length === 0) {
      return {
        classes: [],
        summary: {
          classCount: 0,
          totalMembers: 0,
          activitiesActive: 0,
          todayRisks: 0,
          pendingReview: 0,
          pendingLeaves: 0,
          avgAttendanceRate: 0,
        },
      };
    }

    const items = await Promise.all(
      targets.map(async (target) => {
        const [ov, pendingLeaves] = await Promise.all([
          this.overview({ classCode: target.code }, ctx),
          this.prisma.leaveRequest.count({
            where: { classCode: target.code, status: { in: ['pending', 'officer_approved'] } },
          }),
        ]);
        return {
          classCode: target.code,
          className: target.name,
          totalMembers: ov.totalMembers,
          activitiesTotal: ov.activitiesTotal,
          activitiesActive: ov.activitiesActive,
          todayRecords: ov.todayRecords,
          todayRisks: ov.todayRisks,
          pendingReview: ov.pendingReview,
          pendingLeaves,
          attendanceRate: ov.attendanceRate,
        };
      }),
    );

    const totalMembers = items.reduce((s, c) => s + c.totalMembers, 0);
    const activitiesActive = items.reduce((s, c) => s + c.activitiesActive, 0);
    const todayRisks = items.reduce((s, c) => s + c.todayRisks, 0);
    const pendingReview = items.reduce((s, c) => s + c.pendingReview, 0);
    const pendingLeaves = items.reduce((s, c) => s + c.pendingLeaves, 0);
    const avgAttendanceRate =
      items.length > 0 ? round4(items.reduce((s, c) => s + c.attendanceRate, 0) / items.length) : 0;

    return {
      classes: items,
      summary: {
        classCount: items.length,
        totalMembers,
        activitiesActive,
        todayRisks,
        pendingReview,
        pendingLeaves,
        avgAttendanceRate,
      },
    };
  }

}
