import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthContext, CreateGroupInput } from '@classplus/shared';
import type { Prisma, RegistrationStatus, SignupMode } from '@classplus/db';
import { PrismaService } from '../../prisma/prisma.service';
import { rankInClass, requireRank } from '../../common/access';
import type { RegisterBody, ReviewInput, UpdateGroupInput } from './dto';
import { decideNewStatus, decideReviewStatus } from './signup.policy';

/** 活跃态：占位/限次/互斥只看这三种（与 spec/signup.md §2.1） */
const ACTIVE: RegistrationStatus[] = ['pending', 'confirmed', 'waitlist'];
const INACTIVE: RegistrationStatus[] = ['cancelled', 'rejected'];

type GroupRow = {
  id: bigint;
  activityId: bigint;
  name: string;
  description: string | null;
  capacity: number;
  mode: SignupMode;
  perUserLimit: number;
  allowWaitlist: boolean;
  mutexKey: string;
  extraFields: Prisma.JsonValue | null;
  sortOrder: number;
};

type RegRow = {
  id: bigint;
  groupId: bigint;
  personSno: string;
  personName: string;
  phone: string | null;
  remark: string | null;
  extra: Prisma.JsonValue | null;
  status: RegistrationStatus;
  waitSeq: number | null;
  checkedInAt: Date | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const sid = (v: bigint | null | undefined): string | null => (v === null || v === undefined ? null : String(v));

function mapReg(r: RegRow) {
  return {
    id: sid(r.id),
    groupId: sid(r.groupId),
    personSno: r.personSno,
    personName: r.personName,
    phone: r.phone,
    remark: r.remark,
    extra: r.extra,
    status: r.status,
    waitSeq: r.waitSeq,
    checkedInAt: r.checkedInAt,
    reviewedBy: r.reviewedBy,
    reviewedAt: r.reviewedAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function mapGroup(g: GroupRow) {
  return {
    id: sid(g.id),
    activityId: sid(g.activityId),
    name: g.name,
    description: g.description,
    capacity: g.capacity,
    mode: g.mode,
    perUserLimit: g.perUserLimit,
    allowWaitlist: g.allowWaitlist,
    mutexKey: g.mutexKey,
    extraFields: g.extraFields,
    sortOrder: g.sortOrder,
  };
}

/** 名额行锁：报名的「查余额 → 判定 → 落库」必须串行，绝不用计数字段 */
async function lockGroup(tx: Prisma.TransactionClient, groupId: bigint): Promise<void> {
  await tx.$queryRaw`SELECT id FROM signup_group WHERE id = ${groupId} FOR UPDATE`;
}

/**
 * 活动行锁：除本组名额外，互斥组与活动级组别上限都跨组别判定。
 * 只锁报名组别时，同一人并发报名 A/B 两组会各自读到「还没报」，从而同时通过
 * 互斥 / maxGroups 校验。先锁活动再锁组别，按固定顺序取锁避免死锁。
 */
async function lockActivity(tx: Prisma.TransactionClient, activityId: bigint): Promise<void> {
  await tx.$queryRaw`SELECT id FROM activity_activity WHERE id = ${activityId} FOR UPDATE`;
}

/** 候补队列重排：把该组 waitlist 按 (waitSeq,id) 压成 1..N，消除空洞 */
async function renumberWaitlist(tx: Prisma.TransactionClient, groupId: bigint): Promise<void> {
  const rows = await tx.registration.findMany({
    where: { groupId, status: 'waitlist' },
    orderBy: [{ waitSeq: 'asc' }, { id: 'asc' }],
    select: { id: true, waitSeq: true },
  });
  let i = 0;
  for (const row of rows) {
    i += 1;
    if (row.waitSeq !== i) {
      await tx.registration.update({ where: { id: row.id }, data: { waitSeq: i } });
    }
  }
}

@Injectable()
export class SignupService {
  constructor(private readonly prisma: PrismaService) {}

  // =========================================================================
  // 组别 CRUD
  // =========================================================================

  private async loadActivity(activityId: bigint) {
    const activity = await this.prisma.activity.findUnique({ where: { id: activityId } });
    if (!activity) throw new NotFoundException({ code: 'activity_not_found', message: '活动不存在' });
    return activity;
  }

  private async loadGroupWithActivity(groupId: bigint) {
    const group = await this.prisma.signupGroup.findUnique({
      where: { id: groupId },
      include: { activity: true },
    });
    if (!group) throw new NotFoundException({ code: 'group_not_found', message: '组别不存在' });
    return group;
  }

  /** GET /activities/:id/groups —— 含 confirmed/waitlist/capacity 与我的报名 */
  async listGroups(activityId: bigint, ctx: AuthContext) {
    const activity = await this.loadActivity(activityId);
    if (rankInClass(ctx, activity.classCode) <= 0) {
      throw new ForbiddenException({ code: 'forbidden_class', message: '你不在该班级，不能查看报名组别' });
    }
    const groups = await this.prisma.signupGroup.findMany({
      where: { activityId },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    const ids = groups.map((g) => g.id);
    const counts = ids.length
      ? await this.prisma.registration.groupBy({
          by: ['groupId', 'status'],
          where: { groupId: { in: ids } },
          _count: { _all: true },
        })
      : [];
    const bucket = new Map<string, number>();
    for (const c of counts) bucket.set(`${c.groupId}:${c.status}`, c._count._all);

    const mineRows = ids.length
      ? await this.prisma.registration.findMany({
          where: { personSno: ctx.user.sno, groupId: { in: ids }, status: { in: ACTIVE } },
        })
      : [];
    const mineByGroup = new Map<string, RegRow>();
    for (const m of mineRows) mineByGroup.set(String(m.groupId), m as RegRow);

    /*
      互斥信息在**服务端**算好再下发。

      前端拿不到「同 mutexKey 的其它组别叫什么」，只能把 mutexKey 原样显示
      （`互斥键 time_slot_1`）—— 那是内部字段，学生看不懂；更重要的是
      前端根本不知道「我已经报了互斥的另一组」，按钮照样是可点的。

      旧报名站是在 `/api/event` 里下发 `mutex_peers` 与 `mutexMine` 的，
      这里按同样的口径补回来。
    */
    const peersByKey = new Map<string, string[]>();
    for (const g of groups) {
      if (!g.mutexKey) continue;
      const list = peersByKey.get(g.mutexKey) ?? [];
      list.push(g.name);
      peersByKey.set(g.mutexKey, list);
    }

    /* 我在这场活动里已经占用的组别（活跃状态），用于「已报 X，互斥」与上限提示 */
    const mineActiveGroups = ids.length
      ? await this.prisma.registration.findMany({
          where: {
            personSno: ctx.user.sno,
            status: { in: ACTIVE },
            group: { activityId },
          },
          include: { group: { select: { id: true, name: true, mutexKey: true } } },
        })
      : [];

    const items = groups.map((g) => {
      const confirmed = bucket.get(`${g.id}:confirmed`) ?? 0;
      const waitlist = bucket.get(`${g.id}:waitlist`) ?? 0;
      const pending = bucket.get(`${g.id}:pending`) ?? 0;
      const remaining = Math.max(0, g.capacity - confirmed);
      const mine = mineByGroup.get(String(g.id));
      return {
        ...mapGroup(g as GroupRow),
        confirmed,
        waitlist,
        pending,
        remaining,
        over: Math.max(0, confirmed - g.capacity),
        mine: mine ? mapReg(mine) : null,
        /* 同 mutexKey 的其它组别名（不含自己） */
        mutexPeers: g.mutexKey
          ? (peersByKey.get(g.mutexKey) ?? []).filter((name) => name !== g.name)
          : [],
        /* 我已经报了哪个互斥组（非空则本组不可报） */
        mutexBlockedBy: g.mutexKey
          ? mineActiveGroups.find(
              (r) => r.group.id !== g.id && r.group.mutexKey === g.mutexKey,
            )?.group.name ?? null
          : null,
      };
    });
    return {
      activityId: sid(activity.id),
      classCode: activity.classCode,
      /** 0 = 不限 */
      maxGroups: activity.signupMaxGroups,
      /** 我在这场活动里已占用的组别数 */
      myActiveCount: mineActiveGroups.length,
      items,
    };
  }

  /**
   * GET /activities/:id/roster —— 录取 / 候补名单榜。
   *
   * ## 谁能看
   *
   * **登入且属于本班**即可（`rankInClass > 0`），不需要班委权限，也不需要
   * 活动级开关。旧报名站有个 `events.public_roster` 把名单做成"可选公开"，
   * 但那是为了匿名访客的公开页；这里所有页面都在登录态内，开关只会变成
   * 一个没人记得去勾的坑。
   *
   * ## 暴露什么
   *
   * 只有**姓名 / 组别 / 状态 / 候补位次**。学号、手机号、备注一律不返回 ——
   * 旧站注释写得很明确："只暴露姓名/组别/状态，不暴露学号和手机号"。
   * 名单的用途是"看自己排第几、谁跟我同组"，不是通讯录。
   *
   * ## 排序
   *
   * 组别按 sortOrder；组内 confirmed 按报名先后（createdAt），waitlist 按 waitSeq。
   * 两者分开是因为它们的语义不同：先到先得 vs 队列位次。
   */
  async roster(activityId: bigint, ctx: AuthContext) {
    const activity = await this.loadActivity(activityId);
    if (rankInClass(ctx, activity.classCode) <= 0) {
      throw new ForbiddenException({ code: 'forbidden_class', message: '你不在该班级，看不到名单' });
    }

    const groups = await this.prisma.signupGroup.findMany({
      where: { activityId },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, capacity: true, mode: true },
    });

    const rows = groups.length
      ? await this.prisma.registration.findMany({
          where: {
            groupId: { in: groups.map((g) => g.id) },
            status: { in: ['confirmed', 'waitlist'] },
          },
          select: {
            id: true,
            groupId: true,
            personName: true,
            status: true,
            waitSeq: true,
            createdAt: true,
          },
        })
      : [];

    const byGroup = new Map<string, typeof rows>();
    for (const r of rows) {
      const key = String(r.groupId);
      const list = byGroup.get(key) ?? [];
      list.push(r);
      byGroup.set(key, list);
    }

    const items = groups.map((g) => {
      const list = byGroup.get(String(g.id)) ?? [];
      const confirmed = list
        .filter((r) => r.status === 'confirmed')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || Number(a.id - b.id))
        .map((r) => ({ name: r.personName }));
      const waitlist = list
        .filter((r) => r.status === 'waitlist')
        .sort((a, b) => (a.waitSeq ?? 1e9) - (b.waitSeq ?? 1e9))
        .map((r) => ({ name: r.personName, waitSeq: r.waitSeq }));
      return { id: sid(g.id), name: g.name, capacity: g.capacity, mode: g.mode, confirmed, waitlist };
    });

    return {
      activityId: sid(activity.id),
      classCode: activity.classCode,
      title: activity.title,
      total: items.reduce((n, g) => n + g.confirmed.length + g.waitlist.length, 0),
      items,
    };
  }

  /** POST /activities/:id/groups */
  async createGroup(activityId: bigint, body: CreateGroupInput, ctx: AuthContext) {
    const activity = await this.loadActivity(activityId);
    requireRank(ctx, activity.classCode, 'class_officer');
    const dup = await this.prisma.signupGroup.findFirst({ where: { activityId, name: body.name } });
    if (dup) throw new ConflictException({ code: 'group_name_taken', message: '同名组别已存在' });
    const g = await this.prisma.signupGroup.create({
      data: {
        activityId,
        name: body.name,
        description: body.description ?? null,
        capacity: body.capacity,
        mode: body.mode,
        perUserLimit: body.perUserLimit,
        allowWaitlist: body.allowWaitlist,
        mutexKey: body.mutexKey,
        sortOrder: body.sortOrder,
      },
    });
    return { ...mapGroup(g as GroupRow), confirmed: 0, waitlist: 0, pending: 0, remaining: g.capacity, over: 0 };
  }

  /** PATCH /groups/:gid */
  async updateGroup(groupId: bigint, body: UpdateGroupInput, ctx: AuthContext) {
    const group = await this.loadGroupWithActivity(groupId);
    requireRank(ctx, group.activity.classCode, 'class_officer');
    if (body.name !== undefined && body.name !== group.name) {
      const dup = await this.prisma.signupGroup.findFirst({
        where: { activityId: group.activityId, name: body.name, NOT: { id: groupId } },
      });
      if (dup) throw new ConflictException({ code: 'group_name_taken', message: '同名组别已存在' });
    }
    const data = {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.description !== undefined ? { description: body.description || null } : {}),
      ...(body.capacity !== undefined ? { capacity: body.capacity } : {}),
      ...(body.mode !== undefined ? { mode: body.mode } : {}),
      ...(body.perUserLimit !== undefined ? { perUserLimit: body.perUserLimit } : {}),
      ...(body.allowWaitlist !== undefined ? { allowWaitlist: body.allowWaitlist } : {}),
      ...(body.mutexKey !== undefined ? { mutexKey: body.mutexKey } : {}),
      ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
    };
    /**
     * 名额校验必须和更新在同一个事务、同一把组别行锁内。
     * 先校验提交再单独 UPDATE 会留下窗口：其他报名在两次事务之间挤进来，
     * 新名额随即被写成低于 confirmed，形成超卖。
     */
    const g =
      body.capacity !== undefined
        ? await this.prisma.$transaction(async (tx) => {
            await lockGroup(tx, groupId);
            const confirmed = await tx.registration.count({ where: { groupId, status: 'confirmed' } });
            if (body.capacity! < confirmed) {
              throw new ConflictException({
                code: 'capacity_below_confirmed',
                message: `已有 ${confirmed} 人确认，名额不能改成 ${body.capacity}`,
              });
            }
            return tx.signupGroup.update({ where: { id: groupId }, data });
          })
        : await this.prisma.signupGroup.update({ where: { id: groupId }, data });
    return mapGroup(g as GroupRow);
  }

  /** DELETE /groups/:gid —— 仅当仍有活跃报名（已确认/候补/待审）时禁止删除；已取消/已拒绝的历史记录随组别级联清理 */
  async deleteGroup(groupId: bigint, ctx: AuthContext) {
    const group = await this.loadGroupWithActivity(groupId);
    requireRank(ctx, group.activity.classCode, 'class_officer');
    await this.prisma.$transaction(async (tx) => {
      await lockGroup(tx, groupId);
      const activeUsed = await tx.registration.count({
        where: { groupId, status: { in: ACTIVE } },
      });
      if (activeUsed > 0) {
        throw new ConflictException({
          code: 'group_in_use',
          message: `该组别还有 ${activeUsed} 条有效报名（已确认/候补/待审），请先取消或拒绝后再删除`,
        });
      }
      await tx.signupGroup.delete({ where: { id: groupId } });
    });
    return { ok: true };
  }

  /** GET /groups/:gid/registrations —— 明细，候补按 waitSeq 在前 */
  async listRegistrations(groupId: bigint, ctx: AuthContext) {
    const group = await this.loadGroupWithActivity(groupId);
    requireRank(ctx, group.activity.classCode, 'class_officer');
    const rows = await this.prisma.registration.findMany({
      where: { groupId },
      orderBy: [{ status: 'asc' }, { waitSeq: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const confirmed = rows.filter((r) => r.status === 'confirmed').length;
    const waitlist = rows.filter((r) => r.status === 'waitlist').length;
    return {
      group: { ...mapGroup(group as GroupRow), confirmed, waitlist, capacity: group.capacity, over: Math.max(0, confirmed - group.capacity) },
      items: rows.map((r) => mapReg(r as RegRow)),
    };
  }

  // =========================================================================
  // 报名 / 取消 / 审核
  // =========================================================================

  /**
   * POST /groups/:gid/register
   *
   * 防超卖：$transaction + SELECT ... FOR UPDATE 锁 signup_group 行 → 事务内 COUNT(confirmed)
   * → 按 mode 定状态 → 落库。全程没有任何计数字段。
   */
  async register(groupId: bigint, body: RegisterBody, ctx: AuthContext) {
    const group0 = await this.loadGroupWithActivity(groupId);
    const activity = group0.activity;
    const proxy = body.sno !== undefined && body.sno !== ctx.user.sno;
    if (proxy) requireRank(ctx, activity.classCode, 'class_officer');

    // M5 仅后台代报：本人自助报名一律 403
    if (group0.mode === 'M5' && !proxy) {
      throw new ForbiddenException({ code: 'm5_admin_only', message: '该组别只接受管理员代报' });
    }
    // 自助报名要求活动开放；代报不受窗口限制（spec §2.6）
    if (!proxy && activity.status !== 'open') {
      throw new ConflictException({ code: 'activity_not_open', message: '报名未开放' });
    }
    // 自助报名必须属于活动所在班级；否则知道组别 id 就能跨班占用名额
    if (!proxy && rankInClass(ctx, activity.classCode) <= 0) {
      throw new ForbiddenException({ code: 'forbidden_class', message: '你不在该活动所在班级，不能报名' });
    }

    const targetSno = proxy ? (body.sno as string) : ctx.user.sno;
    const person = await this.prisma.person.findUnique({ where: { sno: targetSno } });
    if (!person) throw new NotFoundException({ code: 'person_not_found', message: `学号 ${targetSno} 不存在` });

    const result = await this.prisma.$transaction(async (tx) => {
      // 跨组互斥/活动级上限必须以整场活动为串行域；锁顺序固定为活动 → 组别
      await lockActivity(tx, group0.activityId);
      await lockGroup(tx, groupId);

      const g = await tx.signupGroup.findUnique({ where: { id: groupId } });
      if (!g) throw new NotFoundException({ code: 'group_not_found', message: '组别不存在' });
      const freshActivity = await tx.activity.findUnique({ where: { id: g.activityId } });
      if (!freshActivity) throw new NotFoundException({ code: 'activity_not_found', message: '活动不存在' });

      if (g.mode === 'M5' && !proxy) {
        throw new ForbiddenException({ code: 'm5_admin_only', message: '该组别只接受管理员代报' });
      }
      if (!proxy && freshActivity.status !== 'open') {
        throw new ConflictException({ code: 'activity_not_open', message: '报名未开放' });
      }

      // 1) 幂等：已有 ACTIVE 记录原样返回
      const existing = await tx.registration.findUnique({
        where: { groupId_personSno: { groupId, personSno: targetSno } },
      });
      if (existing && ACTIVE.includes(existing.status)) {
        return { reg: existing as RegRow, idempotent: true, mode: g.mode };
      }

      // 2) 组内限次（schema 有 @@unique(groupId,personSno)，实际上限恒为 1）
      const usedInGroup = await tx.registration.count({
        where: { groupId, personSno: targetSno, status: { in: ACTIVE } },
      });
      if (usedInGroup >= g.perUserLimit) {
        throw new ConflictException({ code: 'per_user_limit', message: `本组每人最多报 ${g.perUserLimit} 次` });
      }

      // 3) 互斥组
      if (g.mutexKey) {
        const clash = await tx.registration.findFirst({
          where: {
            personSno: targetSno,
            status: { in: ACTIVE },
            group: { activityId: g.activityId, mutexKey: g.mutexKey, NOT: { id: groupId } },
          },
          include: { group: true },
        });
        if (clash) {
          throw new ConflictException({
            code: 'mutex_conflict',
            message: `「${clash.group.name}」与「${g.name}」互斥，只能报其中一个`,
          });
        }
      }

      /*
        3.5) 活动级组别上限：一场活动最多报几个组别。

        旧报名站是 `events.max_groups_per_user`（默认 2），迁移时整列漏了 ——
        于是「一个人把所有组别都报掉」既拦不住也提示不了。

        组别自身 `perUserLimit` 管「同一组能报几次」，这一列管「跨组能报几个」，
        两者正交。表上有 `@@unique(groupId, personSno)`，所以活跃行数即组别数。

        班委代报（proxy）不受限：补录、调人本来就要能越过这条线。
      */
      if (!proxy && freshActivity.signupMaxGroups > 0) {
        const usedGroups = await tx.registration.count({
          where: {
            personSno: targetSno,
            status: { in: ACTIVE },
            group: { activityId: g.activityId },
          },
        });
        if (usedGroups >= freshActivity.signupMaxGroups) {
          throw new ConflictException({
            code: 'max_groups',
            message: `每人最多报 ${freshActivity.signupMaxGroups} 个组别，你已报满`,
          });
        }
      }

      // 4) 名额判定（事务内 COUNT，永远不读计数器；模式语义见 signup.policy.ts）
      const confirmed = await tx.registration.count({ where: { groupId, status: 'confirmed' } });
      const decision = await decideNewStatus(g, confirmed, async () => {
        const max = await tx.registration.aggregate({ where: { groupId }, _max: { waitSeq: true } });
        return (max._max.waitSeq ?? 0) + 1;
      });
      const status: RegistrationStatus = decision.status;
      const waitSeq = decision.waitSeq;

      const data = {
        personName: person.name,
        phone: body.phone ?? person.phone ?? null,
        remark: body.remark ?? null,
        extra: (body.extra ?? undefined) as Prisma.InputJsonValue | undefined,
        status,
        waitSeq,
        checkedInAt: null,
        reviewedBy: null,
        reviewedAt: null,
      };

      // 被取消/被拒过的行按 schema 唯一约束只能复用（不能插入第二行）
      const reg = existing
        ? await tx.registration.update({ where: { id: existing.id }, data })
        : await tx.registration.create({
            data: { groupId, personSno: targetSno, ...data },
          });

      return { reg: reg as RegRow, idempotent: false, mode: g.mode, capacity: g.capacity, confirmed };
    });

    return {
      ...mapReg(result.reg),
      idempotent: result.idempotent,
      promoted: null,
    };
  }

  /** DELETE /registrations/:id —— 取消；取消 confirmed 必须触发一次候补转正 */
  async cancel(registrationId: bigint, ctx: AuthContext) {
    const reg0 = await this.prisma.registration.findUnique({
      where: { id: registrationId },
      include: { group: { include: { activity: true } } },
    });
    if (!reg0) throw new NotFoundException({ code: 'registration_not_found', message: '报名记录不存在' });
    const self = reg0.personSno === ctx.user.sno;
    if (!self) requireRank(ctx, reg0.group.activity.classCode, 'class_officer');
    if (INACTIVE.includes(reg0.status)) {
      throw new ConflictException({ code: 'registration_closed', message: '该报名已结束，无需取消' });
    }

    return this.prisma.$transaction(async (tx) => {
      await lockGroup(tx, reg0.groupId);
      const reg = await tx.registration.findUnique({ where: { id: registrationId } });
      if (!reg || INACTIVE.includes(reg.status)) {
        throw new ConflictException({ code: 'registration_closed', message: '该报名已结束' });
      }
      const group = await tx.signupGroup.findUnique({
        where: { id: reg.groupId },
        select: { capacity: true },
      });

      const wasConfirmed = reg.status === 'confirmed';
      const wasWaitlist = reg.status === 'waitlist';
      await tx.registration.update({
        where: { id: registrationId },
        data: { status: 'cancelled', waitSeq: null },
      });

      let promoted: RegRow | null = null;
      if (wasConfirmed) {
        // 取消一人只腾出 1 个名额；若取消前已超额（M4、代报或改模式），
        // 取消后仍在 capacity 之上，就没有空位可补，不能把候补硬转成 confirmed。
        const confirmed = await tx.registration.count({
          where: { groupId: reg.groupId, status: 'confirmed' },
        });
        if (group && confirmed < group.capacity) {
          // 只补一人：队首 waitlist → confirmed，其余 1..N 重排
          const head = await tx.registration.findFirst({
            where: { groupId: reg.groupId, status: 'waitlist' },
            orderBy: [{ waitSeq: 'asc' }, { id: 'asc' }],
          });
          if (head) {
            promoted = (await tx.registration.update({
              where: { id: head.id },
              data: { status: 'confirmed', waitSeq: null },
            })) as RegRow;
            await renumberWaitlist(tx, reg.groupId);
          }
        }
      } else if (wasWaitlist) {
        // 没有名额被释放，只重排位次
        await renumberWaitlist(tx, reg.groupId);
      }

      return {
        id: sid(reg.id),
        status: 'cancelled' as const,
        promoted: promoted ? mapReg(promoted) : null,
      };
    });
  }

  /** POST /registrations/:id/review */
  async review(registrationId: bigint, body: ReviewInput, ctx: AuthContext) {
    const reg0 = await this.prisma.registration.findUnique({
      where: { id: registrationId },
      include: { group: { include: { activity: true } } },
    });
    if (!reg0) throw new NotFoundException({ code: 'registration_not_found', message: '报名记录不存在' });
    requireRank(ctx, reg0.group.activity.classCode, 'class_officer');

    return this.prisma.$transaction(async (tx) => {
      await lockGroup(tx, reg0.groupId);
      const reg = await tx.registration.findUnique({ where: { id: registrationId }, include: { group: true } });
      if (!reg) throw new NotFoundException({ code: 'registration_not_found', message: '报名记录不存在' });
      const g = reg.group;

      if (body.action === 'reject') {
        // 拒审只针对尚未占位的 pending / waitlist；confirmed 要释放名额应走取消
        // （取消 confirmed 才会触发候补转正，直接 reject 会把已占名额悬空）。
        if (reg.status !== 'pending' && reg.status !== 'waitlist') {
          throw new ConflictException({ code: 'bad_status', message: '只有待审核/候补中的报名可以拒绝' });
        }
        const row = await tx.registration.update({
          where: { id: registrationId },
          data: {
            status: 'rejected',
            waitSeq: null,
            reviewedBy: ctx.user.sno,
            reviewedAt: new Date(),
          },
        });
        if (reg.status === 'waitlist') await renumberWaitlist(tx, reg.groupId);
        return { ...mapReg(row as RegRow), promoted: null };
      }

      // approve：只接受 pending
      if (reg.status !== 'pending') {
        throw new ConflictException({ code: 'bad_status', message: '只有待审核的报名可以通过' });
      }

      // 审核通过：只有 M3 在这里竞争名额（M4 允许超额，M1/M2/M5 一律 confirmed）
      const confirmed = await tx.registration.count({ where: { groupId: g.id, status: 'confirmed' } });
      const decision = await decideReviewStatus(g, confirmed, async () => {
        const max = await tx.registration.aggregate({ where: { groupId: g.id }, _max: { waitSeq: true } });
        return (max._max.waitSeq ?? 0) + 1;
      });
      const status: RegistrationStatus = decision.status;
      const waitSeq = decision.waitSeq;

      const row = await tx.registration.update({
        where: { id: registrationId },
        data: {
          status,
          waitSeq,
          reviewedBy: ctx.user.sno,
          reviewedAt: new Date(),
        },
      });
      return { ...mapReg(row as RegRow), promoted: null };
    });
  }

  /** GET /signup/mine */
  async mine(ctx: AuthContext, q: { classCode?: string; status?: RegistrationStatus; limit: number }) {
    const rows = await this.prisma.registration.findMany({
      where: {
        personSno: ctx.user.sno,
        ...(q.status ? { status: q.status } : {}),
        group: {
          activity: {
            status: { not: 'archived' },
            ...(q.classCode ? { classCode: q.classCode } : {}),
          },
        },
      },
      include: {
        group: {
          include: {
            activity: {
              select: { id: true, code: true, title: true, classCode: true, status: true, startAt: true, endAt: true },
            },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit,
    });

    const items = rows.map((r) => ({
      ...mapReg(r as RegRow),
      group: { id: sid(r.group.id), name: r.group.name, capacity: r.group.capacity, mode: r.group.mode },
      activity: {
        id: sid(r.group.activity.id),
        code: r.group.activity.code,
        title: r.group.activity.title,
        classCode: r.group.activity.classCode,
        status: r.group.activity.status,
        startAt: r.group.activity.startAt,
        endAt: r.group.activity.endAt,
      },
    }));
    return { items, total: items.length };
  }
}

export { ACTIVE as ACTIVE_REGISTRATION_STATUSES, INACTIVE as INACTIVE_REGISTRATION_STATUSES };
