import { Injectable } from '@nestjs/common';
import type { Membership } from '@classplus/db';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * 活动/签到共用的花名册与统计口径。
 *
 * 为什么独立成一个 service：活动详情要 `stats/totalMembers`，签到明细要「全部应到人员 + 未签到补 absent」，
 * 两处必须用同一份名册口径，否则详情页人数和导出 Excel 行数会对不上。
 *
 * 名册口径：`OrgUnit(type=class, code=classCode)` → `Membership(status=active)` → `Person(status!=left)`。
 */

export interface RosterMember {
  sno: string;
  name: string;
  role: string;
  duty: string | null;
}

export interface CheckinStats {
  present: number;
  late: number;
  absent: number;
  leave: number;
  total: number;
  /** 待审记录数：既不算到场也不算缺席（旧站不变量「待审不算缺席」） */
  pending: number;
}

@Injectable()
export class ActivityRosterService {
  constructor(private readonly prisma: PrismaService) {}

  /** 班级 code → orgUnit.id（bigint）；班级不存在返回 null */
  async classUnitId(classCode: string): Promise<bigint | null> {
    const unit = await this.prisma.orgUnit.findFirst({
      where: { code: classCode, type: 'class' },
      select: { id: true },
    });
    return unit ? unit.id : null;
  }

  /** 应到名单（按学号升序，保证详情/导出的行序稳定） */
  async roster(classCode: string): Promise<RosterMember[]> {
    const unitId = await this.classUnitId(classCode);
    if (!unitId) return [];

    const rows = await this.prisma.membership.findMany({
      where: { orgUnitId: unitId, status: 'active' },
      include: { person: { select: { sno: true, name: true, status: true } } },
      orderBy: { person: { sno: 'asc' } },
    });

    return rows
      .filter((row) => row.person.status !== 'left')
      .map((row) => ({
        sno: row.person.sno,
        name: row.person.name,
        role: row.role,
        duty: row.duty ?? null,
      }));
  }

  /** 某人在某班的成员行；不在班返回 null */
  async membership(classCode: string, sno: string): Promise<Membership | null> {
    const unitId = await this.classUnitId(classCode);
    if (!unitId) return null;
    const person = await this.prisma.person.findUnique({ where: { sno }, select: { id: true } });
    if (!person) return null;
    return this.prisma.membership.findUnique({
      where: { personId_orgUnitId: { personId: person.id, orgUnitId: unitId } },
    });
  }

  /** 多个班级的人数，用于活动列表的 `totalMembers` */
  async memberCounts(classCodes: string[]): Promise<Map<string, number>> {
    const codes = [...new Set(classCodes.filter((c) => !!c))];
    const result = new Map<string, number>();
    if (codes.length === 0) return result;

    const units = await this.prisma.orgUnit.findMany({
      where: { code: { in: codes }, type: 'class' },
      select: { id: true, code: true },
    });
    if (units.length === 0) return result;

    const unitIdToCode = new Map(units.map((u) => [String(u.id), u.code]));
    const grouped = await this.prisma.membership.groupBy({
      by: ['orgUnitId'],
      where: {
        orgUnitId: { in: units.map((u) => u.id) },
        status: 'active',
        /**
         * 与 `roster()` 的名册口径保持一致：已离班（Person.status='left'）的人
         * 不计入应到人数。离班只改 person.status，membership 仍是 active，
         * 之前这里漏了这条过滤，导致列表/详情的 totalMembers 比实际名册多。
         */
        person: { status: { not: 'left' } },
      },
      _count: { _all: true },
    });

    for (const code of codes) result.set(code, 0);
    for (const row of grouped) {
      const code = unitIdToCode.get(String(row.orgUnitId));
      if (code) result.set(code, row._count._all);
    }
    return result;
  }

  /**
   * 签到统计。
   * `early` 归入 present（契约 CHECKIN_STATUSES 允许 early，但班级统计只有四档）；
   * absent = 应到 − present − late − leave，且永不小于 0（名单外的人不影响分母）。
   */
  async stats(
    activityId: bigint,
    classCode: string,
    /**
     * 活动时间窗，用来兜住历史"时段式"请假（`activityId` 为空的那些）。
     * 不传就只统计按活动挂的假 —— 老数据会少算，所以调用方应尽量传。
     */
    window?: { startAt: Date; endAt: Date },
  ): Promise<CheckinStats> {
    const [roster, records, leaves] = await Promise.all([
      this.roster(classCode),
      this.prisma.checkinRecord.findMany({
        where: { activityId, direction: 'in' },
        select: { personSno: true, status: true, reviewStatus: true },
      }),
      /*
        已批的假必须参与统计。

        原来这里只查签到记录，「请假」恒为 0，而缺勤用 total 反推 ——
        于是班委在活动详情看到「缺勤 13 / 请假 0」，
        实际是「缺勤 3 / 请假 9」。（考勤明细接口早就算对了，
        两个口径各写一遍才漂的，所以这次合并成 mergeLeave()。）
      */
      this.prisma.leaveRequest.findMany({
        where: {
          classCode,
          status: 'approved',
          ...(window
            ? {
                OR: [
                  { activityId },
                  { activityId: null, startAt: { lte: window.endAt }, endAt: { gte: window.startAt } },
                ],
              }
            : { activityId }),
        },
        select: { personSno: true },
      }),
    ]);

    const counted = summarize(records);
    const merged = mergeLeave(counted, records, leaves.map((l) => l.personSno));
    return {
      ...merged,
      total: roster.length,
      absent: Math.max(
        0,
        roster.length - merged.present - merged.late - merged.leave - merged.pending,
      ),
    };
  }
}

/**
 * 纯函数：把「已批假」并进四档计数。
 *
 * 为什么单独抽出来：明细接口（`checkin.service.statsOf`）与统计接口
 * （`roster.stats`）各写过一遍，漂了一次（请假 0 vs 请假 9）。
 * 现在只允许这一处实现。
 *
 * 规则：
 *   · 请假的人**既不算到场也不算缺勤**
 *   · 已经签到的人不算"请假占位"——他来了就是来了（先请假后到场）
 *   · 记录里本来就标了 `leave` 的（增量数据）一并计入
 */
export function mergeLeave<T extends { personSno: string; reviewStatus?: string }>(
  counted: { present: number; late: number; leave: number; pending: number },
  records: T[],
  leaveSnos: Iterable<string>,
): { present: number; late: number; leave: number; pending: number } {
  /**
   * 只要这个人在本场已有**有效或待审**的签到记录，就不能再算「请假占位」：
   * 待审人数已经单独计在 pending 里，再把他加进 leave 会让
   * `present + late + leave + pending` 超过应到人数，缺勤被反向压成 0。
   * rejected/revoked 等于没来，仍可按已批假计。
   */
  const accounted = new Set(
    records
      .filter((r) => r.reviewStatus !== 'rejected' && r.reviewStatus !== 'revoked')
      .map((r) => r.personSno),
  );
  let leaveOnly = 0;
  for (const sno of new Set(leaveSnos)) {
    if (!accounted.has(sno)) leaveOnly += 1;
  }
  return { ...counted, leave: counted.leave + leaveOnly };
}

/** 纯函数：把签到记录聚合成四档计数（明细接口与统计接口共用） */
export function summarize(
  records: { personSno: string; status: string; reviewStatus?: string }[],
): {
  present: number;
  late: number;
  leave: number;
  pending: number;
} {
  const seen = new Set<string>();
  let present = 0;
  let late = 0;
  let leave = 0;
  let pending = 0;
  for (const record of records) {
    if (seen.has(record.personSno)) continue; // 一人一行，防御脏数据
    seen.add(record.personSno);
    // 待审单独计，作废/驳回等于没来（归入缺席，由 total 反推）
    if (record.reviewStatus === 'pending') { pending += 1; continue; }
    if (record.reviewStatus === 'revoked' || record.reviewStatus === 'rejected') continue;
    if (record.status === 'present' || record.status === 'early') present += 1;
    else if (record.status === 'late') late += 1;
    else if (record.status === 'leave') leave += 1;
  }
  return { present, late, leave, pending };
}
