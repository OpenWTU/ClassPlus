import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { roleRank } from '@classplus/shared';
import type { AuthContext } from '@classplus/shared';
import type { LeaveStatus, Prisma } from '@classplus/db';
import { PrismaService } from '../../prisma/prisma.service';
import { SettleService } from './settle.service';
import { PushService } from '../push/push.service';
import { rankInClass, requireRank, resolveClassCode, visibleClassCodes } from '../../common/access';
import type { LeaveListQuery } from './dto';

/**
 * 请假（契约 §5 下半）。
 *
 * 状态机（班委一级 / 班长二级）：
 *   pending ──班委 approve──> officer_approved ──班长 approve──> approved
 *   pending ──班长 approve──> approved          （班长一签到底，与 spec §3.1 的「两签一次走完」一致）
 *   pending | officer_approved ──reject──> rejected        （驳回 officer_approved 需班长）
 *   pending | officer_approved ──cancel──> cancelled       （本人，或班长代撤）
 * approved / rejected 是终态。
 */

const LIVE: LeaveStatus[] = ['pending', 'officer_approved', 'approved'];

/**
 * 代同学请假时的审批档位：
 *   none    = 不代审（普通学生自助申请，或班委名单误含本人时的退回）
 *   officer = 班委代请：直接落成「班委初审已通过」，等班长终审
 *   leader  = 班长/管理员代请：一次走完两签，直接 approved
 */
type ProxyApproval = 'none' | 'officer' | 'leader';

type LeaveRow = {
  id: bigint;
  personSno: string;
  personName: string;
  classCode: string;
  activityId: bigint | null;
  startAt: Date;
  endAt: Date;
  reason: string;
  status: LeaveStatus;
  officerBy: string | null;
  officerAt: Date | null;
  officerNote: string | null;
  leaderBy: string | null;
  leaderAt: Date | null;
  leaderNote: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const sid = (v: bigint | null | undefined): string | null => (v === null || v === undefined ? null : String(v));

/** 学号 → 姓名。审批人原来只下发学号，界面就显示成一串数字 */
type NameOf = (sno: string) => string | null;

function mapLeave(l: LeaveRow, nameOf?: NameOf) {
  const nameFor = (sno: string | null): string | null =>
    sno ? (nameOf?.(sno) ?? null) : null;
  return {
    id: sid(l.id),
    personSno: l.personSno,
    personName: l.personName,
    classCode: l.classCode,
    /** 按活动请假时指向具体签到活动；时段式的历史数据为空 */
    activityId: l.activityId ? sid(l.activityId) : null,
    startAt: l.startAt,
    endAt: l.endAt,
    reason: l.reason,
    status: l.status,
    officerBy: l.officerBy,
    /** 审批人姓名：前端拿它显示「班委 孙涛 通过」，而不是「班委 2026000112 通过」 */
    officerName: nameFor(l.officerBy),
    officerAt: l.officerAt,
    officerNote: l.officerNote,
    leaderBy: l.leaderBy,
    leaderName: nameFor(l.leaderBy),
    leaderAt: l.leaderAt,
    leaderNote: l.leaderNote,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
  };
}

@Injectable()
export class LeaveService {
  constructor(
    private readonly prisma: PrismaService,
    /** 已批假被撤销后，已关闭的活动要重算积分（否则留着"请假 0 分"） */
    private readonly settle: SettleService,
    @Optional() private readonly push?: PushService,
  ) {}

  /**
   * 这条假对应的活动是否已经开始。
   *
   * 新数据按 `activityId` 精确查；历史时段式数据没有活动，用 `startAt` 兜底。
   */
  private async leaveStarted(leave: { activityId: bigint | null; startAt: Date }): Promise<boolean> {
    const now = new Date();
    if (!leave.activityId) return leave.startAt <= now;
    const activity = await this.prisma.activity.findUnique({
      where: { id: leave.activityId },
      select: { startAt: true },
    });
    return activity ? activity.startAt <= now : leave.startAt <= now;
  }

  /**
   * 重算请假所涉活动的结算。
   *
   * 两个入口都会调：**批准**（晚批的假要把已经扣掉的分撤回来）与
   * **撤销已批假**（假没了，缺勤要重新算上）。进行中的活动还没结算，直接跳过。
   */

  /** 学生提交请假后异步推送给本班班委与班长 */
  private notifyOfficersOnSubmit(classCode: string, personName: string, reason: string, count = 1): void {
    if (!this.push) return;
    const push = this.push;
    void (async () => {
      try {
        const officers = await this.prisma.membership.findMany({
          where: {
            status: 'active',
            role: { in: ['officer', 'admin'] },
            orgUnit: { code: classCode },
          },
          select: { person: { select: { sno: true } } },
        });
        const snos = [...new Set(officers.map((o) => o.person.sno).filter(Boolean))];
        if (snos.length === 0) return;
        const snippet = reason.trim().slice(0, 40) || '请假申请';
        const suffix = count > 1 ? `（共 ${count} 场活动）` : '';
        await push.notifyMany(snos, {
          title: '新的请假申请待审批',
          body: `${personName} 提交了请假申请${suffix}：${snippet}`,
          path: '/leave',
        });
      } catch {
        /* 推送失败不影响请假提交主流程 */
      }
    })();
  }

  /** 班委/班长审批通过或驳回后异步推送给请假本人 */
  private notifyStudentOnDecision(
    personSno: string,
    status: 'officer_approved' | 'approved' | 'rejected',
    note: string | null,
  ): void {
    if (!this.push) return;
    const push = this.push;
    void (async () => {
      try {
        const title =
          status === 'approved'
            ? '请假申请已批准'
            : status === 'officer_approved'
              ? '请假初审已通过'
              : '请假申请已驳回';
        const base =
          status === 'approved'
            ? '你的请假单已终审通过，考勤与积分将自动同步。'
            : status === 'officer_approved'
              ? '班委已初审通过，等待班长终审。'
              : '你的请假单未通过审批，请查看原因或联系班委。';
        const body = note ? `${base} 备注：${note.slice(0, 60)}` : base;
        await push.notify(personSno, { title, body, path: '/leave' });
      } catch {
        /* 推送失败不影响审批主流程 */
      }
    })();
  }

  private resettleIfClosed(leave: { activityId: bigint | null; startAt: Date; endAt: Date; classCode: string }): void {
    void (async () => {
      try {
        const activities = leave.activityId
          ? await this.prisma.activity.findMany({
              where: { id: leave.activityId, status: 'closed' },
              select: { id: true },
            })
          : await this.prisma.activity.findMany({
              where: {
                classCode: leave.classCode,
                status: 'closed',
                startAt: { lte: leave.endAt },
                endAt: { gte: leave.startAt },
              },
              select: { id: true },
            });
        for (const activity of activities) {
          await this.settle.settleAuto(activity.id);
        }
      } catch {
        /* 重算失败不影响撤销本身；班委可在结算中心手动补 */
      }
    })();
  }

  /**
   * 把 LeaveRow 映射成 DTO，并**补上审批人姓名**。
   *
   * 原来只下发 `officerBy` / `leaderBy` 学号，界面就显示成
   * 「班委 2026000103 通过」—— 一屏几十条时完全认不出是谁批的。
   * 一次把涉及的人捞出来做映射，不逐条查。
   */
  private async mapMany(rows: LeaveRow[]): Promise<ReturnType<typeof mapLeave>[]> {
    const snos = [
      ...new Set(rows.flatMap((r) => [r.officerBy, r.leaderBy]).filter((v): v is string => Boolean(v))),
    ];
    const people = snos.length
      ? await this.prisma.person.findMany({
          where: { sno: { in: snos } },
          select: { sno: true, name: true },
        })
      : [];
    const nameMap = new Map(people.map((p) => [p.sno, p.name]));
    const nameOf: NameOf = (sno) => nameMap.get(sno) ?? null;
    return rows.map((r) => mapLeave(r, nameOf));
  }

  /** 单条版本（create / review 的返回值也要带姓名） */
  private async mapOne(row: LeaveRow) {
    return (await this.mapMany([row]))[0]!;
  }

  /** GET /leaves —— 学生只看自己；班委/班长看全班 */
  async list(q: LeaveListQuery, ctx: AuthContext) {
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
      ...(q.status ? { status: q.status } : {}),
      ...(sno ? { personSno: sno } : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.leaveRequest.count({ where }),
      this.prisma.leaveRequest.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.size,
        take: q.size,
      }),
    ]);

    return {
      items: await this.mapMany(rows as LeaveRow[]),
      total,
      page: q.page,
      size: q.size,
      scope: onlyMine ? 'self' : 'class',
    };
  }

  /** POST /leaves —— 只有本人能提交 */
  /**
   * 校验这些活动能不能被请：必须存在、属于本班、且**还没开始**。
   *
   * 「未开始」是产品口径 —— 签到了才请假的属于事后补假，走班委改判，
   * 不该在自助入口放开，否则考勤就没有约束力了。
   */
  private async assertLeaveable(activityIds: string[], classCode: string): Promise<void> {
    const rows = await this.prisma.activity.findMany({
      where: { id: { in: activityIds.map((id) => BigInt(id)) }, classCode },
      select: { id: true, title: true, startAt: true, checkinEnabled: true, status: true },
    });
    if (rows.length !== activityIds.length) {
      throw new BadRequestException({ code: 'activity_not_found', message: '有活动不存在或不属于本班' });
    }
    const now = Date.now();
    for (const row of rows) {
      if (!row.checkinEnabled) {
        throw new BadRequestException({
          code: 'not_checkin_activity',
          message: `「${row.title}」不是签到活动，无法请假`,
        });
      }
      // 只有已发布且仍可用的活动能请假；草稿/取消/归档/已关闭的场次不应出现在可选项里
      if (row.status !== 'open' && row.status !== 'paused') {
        throw new BadRequestException({
          code: 'activity_not_leaveable',
          message: `「${row.title}」当前状态不可请假`,
        });
      }
      if (row.startAt.getTime() <= now) {
        throw new BadRequestException({
          code: 'activity_started',
          message: `「${row.title}」已经开始了，需要补假请联系班委`,
        });
      }
    }
  }

  /**
   * 落一条请假单；同一人同一活动已有未了结的单子就不重复建。
   * `proxyApproval` 见 [ProxyApproval]：学生自助/班长代请/班委代请三种落库档位。
   */
  private async createOne(
    classCode: string,
    personSno: string,
    personName: string,
    activityId: bigint,
    reason: string,
    ctx: AuthContext,
    proxyApproval: ProxyApproval = 'none',
  ): Promise<{ row: ReturnType<typeof mapLeave>; inserted: boolean }> {
    let inserted = false;
    /**
     * 班委不能自审自己的假。
     * 代请名单里若混入本人（直接调接口 / 旧客户端），按普通待审落单，
     * 交给其他班委或班长处理，不能借批量代请给自己盖「班委初审通过」。
     */
    const approval: ProxyApproval =
      proxyApproval === 'officer' && personSno === ctx.user.sno ? 'none' : proxyApproval;
    const finalApprove = approval === 'leader';
    const officerApprove = approval === 'officer' || finalApprove;
    const row = await this.prisma.$transaction(async (tx) => {
      // 同一活动的建单串行化：先查 LIVE 再 create 的两步在并发下会各自漏过对方，
      // 同一人同一活动就会落下两张未了结的请假单。
      await tx.$queryRaw`SELECT id FROM activity_activity WHERE id = ${activityId} FOR UPDATE`;

      const existing = await tx.leaveRequest.findFirst({
        where: { personSno, activityId, status: { in: LIVE } },
      });
      const now = new Date();
      if (existing) {
        // 代请承诺落成对应审批档位：已有一张未了结的单子时不能原样返回，
        // 否则接口成功、前端提示已提交，库里却还停在 pending。
        if (approval === 'none' || existing.status === 'approved') return existing;
        if (approval === 'officer' && existing.status === 'officer_approved') return existing;
        inserted = false;
        return tx.leaveRequest.update({
          where: { id: existing.id },
          data: {
            status: finalApprove ? 'approved' : 'officer_approved',
            ...(existing.officerBy ? {} : { officerBy: ctx.user.sno, officerAt: now }),
            ...(finalApprove ? { leaderBy: ctx.user.sno, leaderAt: now } : {}),
          },
        });
      }

      // 时间段字段保留写入：结算与旧逻辑仍会读它
      const activity = await tx.activity.findUnique({
        where: { id: activityId },
        select: { startAt: true, endAt: true },
      });
      inserted = true;
      return tx.leaveRequest.create({
        data: {
          personSno,
          personName,
          classCode,
          activityId,
          startAt: activity?.startAt ?? new Date(),
          endAt: activity?.endAt ?? new Date(),
          reason,
          status: finalApprove ? 'approved' : approval === 'officer' ? 'officer_approved' : 'pending',
          // 班委代请记录班委初审；班长/管理员代请一次走完两签；学生自助从待班委初审开始
          ...(personSno !== ctx.user.sno || officerApprove
            ? { officerBy: ctx.user.sno, officerAt: now }
            : {}),
          ...(finalApprove ? { leaderBy: ctx.user.sno, leaderAt: now } : {}),
        },
      });
    });
    return { row: await this.mapOne(row as LeaveRow), inserted };
  }

  async create(
    body: {
      activityIds?: string[];
      startAt?: Date;
      endAt?: Date;
      reason: string;
      /** 班委批量请假时指定对象；不传就是给自己请 */
      snos?: string[];
    },
    rawClassCode: string | undefined,
    ctx: AuthContext,
  ) {
    const classCode = resolveClassCode(ctx, rawClassCode);

    // ---- 班委批量：一次给多个人、多个活动请假 ----
    if (body.snos && body.snos.length > 0) {
      const rank = rankInClass(ctx, classCode);
      if (rank < roleRank('class_officer')) {
        throw new ForbiddenException({
          code: 'insufficient_role',
          message: '只有班委及以上能给同学批量请假',
        });
      }
      /** 班长/管理员一签到底；班委代请只过初审，仍由班长终审 */
      const proxyApproval: ProxyApproval =
        rank >= roleRank('class_admin') ? 'leader' : 'officer';
      const ids = body.activityIds ?? [];
      if (ids.length === 0) {
        throw new BadRequestException({ code: 'no_activity', message: '请选择要请假的活动' });
      }
      await this.assertLeaveable(ids, classCode);
      const persons = await this.prisma.person.findMany({
        where: {
          sno: { in: body.snos },
          status: 'active',
          // 只能替本班在册成员批量请假，不能借本班活动写外班同学的记录
          memberships: { some: { status: 'active', orgUnit: { code: classCode } } },
        },
        select: { sno: true, name: true },
      });
      const rows: unknown[] = [];
      let created = 0;
      for (const target of persons) {
        for (const aid of ids) {
          const r = await this.createOne(
            classCode,
            target.sno,
            target.name,
            BigInt(aid),
            body.reason,
            ctx,
            proxyApproval,
          );
          rows.push(r.row);
          if (r.inserted) created += 1;
        }
      }
      // created 只统计本次真正新建的记录；幂等返回/升级已有单只进 rows
      return { created, rows };
    }

    const person = await this.prisma.person.findUnique({ where: { sno: ctx.user.sno } });
    if (!person) throw new NotFoundException({ code: 'person_not_found', message: '人员不存在' });

    /**
     * 按活动请假（主路径）：勾选几个活动就落几条单，一条对一个活动。
     * 已开始的不能请 —— 「未开始的签到」才有意义，事后再请就是补假了。
     */
    if (body.activityIds && body.activityIds.length > 0) {
      await this.assertLeaveable(body.activityIds, classCode);
      const rows: unknown[] = [];
      let created = 0;
      for (const aid of body.activityIds) {
        const r = await this.createOne(classCode, person.sno, person.name, BigInt(aid), body.reason, ctx);
        rows.push(r.row);
        if (r.inserted) created += 1;
      }
      if (created > 0) this.notifyOfficersOnSubmit(classCode, person.name, body.reason, created);
      return { created, rows };
    }

    if (!body.startAt || !body.endAt) {
      throw new BadRequestException({ code: 'no_window', message: '请选择要请假的活动，或填写时间段' });
    }
    if (body.endAt.getTime() < body.startAt.getTime()) {
      throw new BadRequestException({ code: 'bad_window', message: '结束时间早于开始时间' });
    }
    const startAt = body.startAt;
    const endAt = body.endAt;

    /**
     * 时间段请假同样不允许倒填（2026-12-09 安全审查 H2）。
     *
     * ## 原来漏在哪
     *
     * `assertLeaveable()`（"必须还没开始"）只在 `activityIds` 分支被调用。
     * 时间段分支只校验了 `endAt >= startAt`，于是可以给**已经结束**的活动
     * 倒填一张假条：
     *
     *   活动结束 → 已自动结算 → 名下有一条 -20 缺勤
     *   → 倒填该时段的假 → 班长自批
     *   → 触发重算 → `tagsFrom` 把人判成 leave → 不产分录
     *   → `applyPlan` 的 stale 清理把那条 -20 **物理删除**
     *   → 总分凭空回血 20 分，审计里只有"自批"两个字
     *
     * 这是唯一一条不需要伪造现场就能改分的完整链条，必须堵。
     *
     * ## 口径
     *
     * 时段内只要有**已开始**的考勤活动，就拒绝时间段请假 —— 让它去走
     * 「按活动请假」那条有完整校验的路径。对于没有任何活动重叠的
     * 纯时段请假（比如提前请下周的假），不受影响。
     */
    const started = await this.prisma.activity.findFirst({
      where: {
        classCode,
        // 只看是否开启签到；活动类（event）签到同样属于考勤，不能用时段补假绕开
        checkinEnabled: true,
        startAt: { lt: endAt },
        endAt: { gt: startAt },
        status: { in: ['open', 'closed', 'archived'] },
      },
      select: { title: true, startAt: true },
      orderBy: { startAt: 'asc' },
    });
    if (started && started.startAt.getTime() <= Date.now()) {
      throw new BadRequestException({
        code: 'activity_started',
        message: `该时段包含已开始的考勤「${started.title}」，无法用时间段补假；请改用「按活动请假」并联系班委`,
      });
    }

    const row = await this.prisma.$transaction(async (tx) => {
      // 同一人的时段建单串行化，避免并发提交时两张单都查不到对方而重复落库。
      await tx.$queryRaw`SELECT id FROM identity_person WHERE sno = ${ctx.user.sno} FOR UPDATE`;

      // 同一时段不允许两张未了结的请假单
      const overlap = await tx.leaveRequest.findFirst({
        where: {
          personSno: ctx.user.sno,
          classCode,
          status: { in: LIVE },
          startAt: { lte: endAt },
          endAt: { gte: startAt },
        },
      });
      if (overlap) {
        throw new ConflictException({
          code: 'leave_overlap',
          message: `该时段已有请假单（${overlap.startAt.toISOString()} ~ ${overlap.endAt.toISOString()}）`,
        });
      }

      return tx.leaveRequest.create({
        data: {
          personSno: ctx.user.sno,
          personName: person.name,
          classCode,
          startAt,
          endAt,
          reason: body.reason,
          status: 'pending',
        },
      });
    });
    this.notifyOfficersOnSubmit(classCode, person.name, body.reason, 1);
    return this.mapOne(row as LeaveRow);
  }

  /**
   * 状态迁移必须带上前置状态做条件更新。先读状态、再无条件 update 会让
   * 「通过」与「撤销/驳回」并发时后写覆盖先写，最终状态取决于请求到达顺序，
   * 甚至出现已批准单被静默覆盖成已撤销。0 行命中即说明状态已被其他请求推进。
   */
  private async updateIfStatus(
    leaveId: bigint,
    status: LeaveStatus | LeaveStatus[],
    data: Prisma.LeaveRequestUpdateManyMutationInput,
  ): Promise<LeaveRow> {
    /**
     * 行锁事务内完成「校验前置状态 → 更新 → 读回」：
     * 原实现 updateMany 成功后单独 findUnique，返回体可能已是另一并发请求推进后的状态；
     * 现在 SELECT ... FOR UPDATE 后状态与更新/读回都处于同一事务，返回值即本次写入结果。
     */
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM score_leave WHERE id = ${leaveId} FOR UPDATE
      `;
      if (!locked.length) {
        throw new NotFoundException({ code: 'leave_not_found', message: '请假单不存在' });
      }
      const allowed = Array.isArray(status) ? status.includes(locked[0].status as LeaveStatus) : locked[0].status === status;
      if (!allowed) {
        throw new ConflictException({ code: 'bad_status', message: '请假单状态已变化，请刷新后重试' });
      }
      await tx.leaveRequest.updateMany({ where: { id: leaveId }, data });
      const row = await tx.leaveRequest.findUnique({ where: { id: leaveId } });
      if (!row) throw new NotFoundException({ code: 'leave_not_found', message: '请假单不存在' });
      return row as LeaveRow;
    });
  }

  /** POST /leaves/:id/action */
  async action(leaveId: bigint, body: { action: 'approve' | 'reject' | 'cancel'; note?: string }, ctx: AuthContext) {
    const leave = await this.prisma.leaveRequest.findUnique({ where: { id: leaveId } });
    if (!leave) throw new NotFoundException({ code: 'leave_not_found', message: '请假单不存在' });

    const rank = rankInClass(ctx, leave.classCode);
    const rawNote = body.note?.slice(0, 200) ?? null;
    /** 自批时强制打标，避免事后看不出这是自己批的自己 */
    const note = leave.personSno === ctx.user.sno
      ? (rawNote ? `自批｜${rawNote}` : '自批')
      : rawNote;
    const now = new Date();

    if (body.action === 'cancel') {
      const self = leave.personSno === ctx.user.sno;
      if (!self && rank < 3) {
        throw new ForbiddenException({ code: 'insufficient_role', message: '只能撤销自己的请假单' });
      }

      /*
        ---- 已批准的假也能撤（"批错了想撤"）----

        原来 approved 是终态、只能改判，班委批错人之后没有任何入口，
        只能去数据库改。现在分两条：

          · 班长（rank>=3）：任何时候都能撤任何人的已批假（批错的就是班委，
            所以撤的权限一定要比批的权限高一级）
          · 本人：只能撤**还没开始**的（活动已开始还撤，等于用撤销去洗缺勤，
            那应该由班长判断）

        撤销后如果活动已经关闭，要**重算结算** —— 否则积分里那条
        「请假 0 分」会留着，考勤却已经变成缺勤。
      */
      const isApproved = leave.status === 'approved';
      if (isApproved) {
        if (!self && rank < 3) {
          throw new ForbiddenException({
            code: 'needs_class_admin',
            message: '已批准的请假需要班长撤销（班委批错的请找班长）',
          });
        }
        if (self) {
          const started = await this.leaveStarted(leave);
          if (started) {
            throw new ConflictException({
              code: 'activity_started',
              message: '活动已经开始，撤销已批假需要班长操作',
            });
          }
        }
      } else if (leave.status !== 'pending' && leave.status !== 'officer_approved') {
        throw new ConflictException({ code: 'bad_status', message: '当前状态的请假单不能撤销' });
      }

      const row = await this.updateIfStatus(
        leaveId,
        isApproved ? 'approved' : ['pending', 'officer_approved'],
        {
          status: 'cancelled',
          /* 撤销已批假必须留痕：谁在什么时候把已经生效的假撤了 */
          ...(isApproved
            ? { leaderBy: ctx.user.sno, leaderAt: now, leaderNote: note ?? '撤销已批假' }
            : {}),
        },
      );

      if (isApproved) this.resettleIfClosed(leave);

      return this.mapOne(row as LeaveRow);
    }

    // approve / reject 都需要班委及以上
    requireRank(ctx, leave.classCode, 'class_officer');

    /**
     * 自审的处理（2026-12-09 补）。
     *
     * ## 为什么不再一律禁止
     *
     * 终审只有班长能做（`rank >= 3`）。如果班长请假也禁止自批，
     * 那张单子就**永远走不到 approved** —— 会一直挂在 pending，
     * 而请假条数直接算进考勤，学生看着自己的记录停在"待审批"无从处理。
     * 单班长的小班里这几乎是必现的死锁。
     *
     * 所以放开班长自批，但必须留痕：
     *   · 只有 `rank >= 3` 能自批（班委仍不能自审，那是监督位）
     *   · 备注强制带上「自批」，审批留痕里一眼能看出来，便于事后追溯
     *   · 自己驳回自己不放开 —— 那是「撤销」的语义，走 cancel
     */
    const selfReview = leave.personSno === ctx.user.sno;

    if (selfReview && body.action === 'reject') {
      throw new BadRequestException({
        code: 'self_reject',
        message: '不能驳回自己的请假单；如果不需要了请用「撤销」',
      });
    }
    if (selfReview && rank < 3) {
      throw new ForbiddenException({
        code: 'needs_class_admin',
        message: '自审需要班长权限；你的请假单请等班长或平台管理员处理',
      });
    }

    if (body.action === 'reject') {
      if (leave.status === 'rejected' || leave.status === 'cancelled' || leave.status === 'approved') {
        throw new ConflictException({ code: 'bad_status', message: '该请假单已是终态，不能驳回' });
      }
      if (leave.status === 'officer_approved' && rank < 3) {
        throw new ForbiddenException({ code: 'needs_class_admin', message: '终审需要班长操作' });
      }
      const row = await this.updateIfStatus(leaveId, leave.status, {
        status: 'rejected',
        ...(leave.status === 'pending'
          ? { officerBy: ctx.user.sno, officerAt: now, officerNote: note }
          : { leaderBy: ctx.user.sno, leaderAt: now, leaderNote: note }),
      });
      if (!selfReview) this.notifyStudentOnDecision(leave.personSno, 'rejected', note);
      return this.mapOne(row as LeaveRow);
    }

    // approve
    if (leave.status === 'pending') {
      if (rank >= 3) {
        // 班长一签到底：两签都留痕
        const row = await this.updateIfStatus(leaveId, 'pending', {
          status: 'approved',
          officerBy: ctx.user.sno,
          officerAt: now,
          officerNote: note,
          leaderBy: ctx.user.sno,
          leaderAt: now,
          leaderNote: note,
        });
        /*
          批准后**必须重算**已关闭的活动。

          结算是按"当时的假"算的：如果活动早就结算过（那天算成了缺勤 -20），
          事后才把假批下来，不重算的话分数永远扣着 ——
          班委看到的却是"已准假"，两边对不上。
          `settleAuto` 有指纹守卫，事实没变时是空转，所以这里可以无脑调。
        */
        this.resettleIfClosed(leave);
        if (!selfReview) this.notifyStudentOnDecision(leave.personSno, 'approved', note);
        return this.mapOne(row as LeaveRow);
      }
      const row = await this.updateIfStatus(leaveId, 'pending', {
        status: 'officer_approved',
        officerBy: ctx.user.sno,
        officerAt: now,
        officerNote: note,
      });
      if (!selfReview) this.notifyStudentOnDecision(leave.personSno, 'officer_approved', note);
      return this.mapOne(row as LeaveRow);
    }

    if (leave.status === 'officer_approved') {
      if (rank < 3) throw new ForbiddenException({ code: 'needs_class_admin', message: '终审需要班长操作' });
      const row = await this.updateIfStatus(leaveId, 'officer_approved', {
        status: 'approved',
        leaderBy: ctx.user.sno,
        leaderAt: now,
        leaderNote: note,
      });
      /* 同上：终审通过后重算已关闭的活动，把可能已写下的缺勤/迟到分录撤掉 */
      this.resettleIfClosed(leave);
      if (!selfReview) this.notifyStudentOnDecision(leave.personSno, 'approved', note);
      return this.mapOne(row as LeaveRow);
    }

    throw new ConflictException({ code: 'bad_status', message: '该请假单已是终态，不能再通过' });
  }
}

export { mapLeave };
export type { LeaveRow };
