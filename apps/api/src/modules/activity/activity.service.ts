import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Logger, Optional } from '@nestjs/common';
import { DistributedLockService } from '../../common/distributed-lock';
import { Cron } from '@nestjs/schedule';
import QRCode from 'qrcode';
import type { Activity } from '@classplus/db';
import { Prisma } from '@classplus/db';
import type { AuthContext, CreateActivityInput, CheckinPolicy } from '@classplus/shared';
import { roleRank } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import {
  phaseAllowsCheckin,
  phaseAllowsCheckout,
  phaseTimingOf,
  resolvePhase,
  type CheckinPhase,
} from '../checkin/checkin.phase';
import { randomToken } from '../../common/crypto';
import {
  ACTIVITY_STATUS_FLOW,
  ACTIVITY_STATUS_LABELS,
  ACTIVITY_STATUS_MESSAGE,
  DEAD_STATUSES,
  generateActivityCode,
  mergeCheckinPolicy,
  mergeScorePolicy,
  normalizeCheckinPolicy,
  normalizeScorePolicy,
} from './activity.policy';
import {
  parseActivityId,
  serializeActivity,
  serializeCheckinRecord,
  type SerializedActivity,
} from './activity.mapper';
import type { ListActivitiesQuery, UpdateActivityInput } from './activity.dto';
import { ActivityRosterService } from './roster.service';
import { SettleService } from '../score/settle.service';

/** 二维码默认最长寿命 30 分钟，且不越过活动结束时间 */
/**
 * 补结算只回看这么久。
 *
 * 48 小时 =「最近两天」，覆盖「活动结束后一天才有人打开页面」的真实节奏，
 * 又不会误伤历史：当前数据里 29 小时的活动会被补上，其余待结算活动都在
 * 80 小时以上（3 天以前，属于导入的历史数据，要不要计分由班委自己决定）。
 *
 * **不要放大到「全部历史」**：实测 12 个历史活动会把班级总分从 +380 变成 −465。
 */
const CATCHUP_HOURS = 48;
const QR_TTL_MS = 30 * 60 * 1000;
const QR_MIN_TTL_MS = 60 * 1000;

/** 复制活动时起止时间整体后移的量（「下周同一时间」的默认口径） */
const DUPLICATE_SHIFT_MS = 7 * 24 * 60 * 60 * 1000;
/** 副本标题后缀；`Activity.title` 是 VarChar(128)，拼后缀前先截断原标题 */
const DUPLICATE_TITLE_SUFFIX = '（副本）';
const TITLE_MAX_LENGTH = 128;

export interface GroupSummary {
  id: string;
  name: string;
  description: string | null;
  capacity: number;
  mode: string;
  sortOrder: number;
  confirmed: number;
  waitlist: number;
  pending: number;
}

export interface ActivityDetail extends SerializedActivity {
  stats: {
    present: number;
    late: number;
    absent: number;
    leave: number;
    total: number;
    /** 待审记录数（大屏与列表页都要显示「待审 N」） */
    pending: number;
  };
  groups: GroupSummary[];
  myCheckin: ReturnType<typeof serializeCheckinRecord> | null;
  /** 服务端推导的相位，前端据此决定显示「签到/签退/已结束」 */
  phase: CheckinPhase;
  canCheckin: boolean;
  canCheckout: boolean;
  /** 本人签退记录（未签退为 null），配合 phase 判断是否「待签退」 */
  myCheckout: ReturnType<typeof serializeCheckinRecord> | null;
}

const asJson = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class ActivityService {
  private readonly log = new Logger('ActivityService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly roster: ActivityRosterService,
    /** 活动关闭时自动结算，见 sweepExpired */
    private readonly settle: SettleService,
    @Optional() private readonly locks?: DistributedLockService,
  ) {}

  // ---------------------------------------------------------------- 权限

  /** 当前用户在某班级工作区的外部角色（不在该工作区返回 null） */
  roleIn(ctx: AuthContext, classCode: string): string | null {
    const ws = ctx.workspaces.find((w) => w.slug === classCode || w.code === classCode);
    return ws ? ws.role : null;
  }

  canOfficer(classCode: string, ctx: AuthContext): boolean {
    if (ctx.platform) return true;
    const role = this.roleIn(ctx, classCode);
    return !!role && roleRank(role) >= roleRank('class_officer');
  }

  /** 写操作：班委及以上（守卫的 `@RequireRole` 只能判「任意工作区」，这里补班级范围） */
  assertOfficer(classCode: string, ctx: AuthContext): void {
    if (this.canOfficer(classCode, ctx)) return;
    throw new ForbiddenException({
      code: 'insufficient_role',
      message: '需要该班级的班委及以上权限',
    });
  }

  assertAdmin(classCode: string, ctx: AuthContext): void {
    if (ctx.platform) return;
    const role = this.roleIn(ctx, classCode);
    if (role && roleRank(role) >= roleRank('class_admin')) return;
    throw new ForbiddenException({ code: 'insufficient_role', message: '需要该班级的班长权限' });
  }

  /** 读操作：必须是该班工作区成员（或平台/跨班管理员） */
  assertMember(classCode: string, ctx: AuthContext): void {
    if (ctx.platform) return;
    if (this.roleIn(ctx, classCode)) return;
    throw new ForbiddenException({ code: 'forbidden_class', message: '你不在该班级工作区，无权访问' });
  }

  // ---------------------------------------------------------------- 取数

  async findActivityOrThrow(rawId: string): Promise<Activity> {
    const id = parseActivityId(rawId);
    let activity = await this.prisma.activity.findUnique({ where: { id } });
    if (!activity) throw new NotFoundException({ code: 'activity_not_found', message: '活动不存在' });

    // 单活动版懒清扫：直接进详情页时也要能看到「已自动结束」
    if (activity.status === 'open' && activity.endAt.getTime() < Date.now()) {
      const { windowMin } = this.checkinPolicyOf(activity);
      if (activity.endAt.getTime() + (windowMin ?? 15) * 60_000 < Date.now()) {
        activity = await this.prisma.activity.update({
          where: { id },
          data: { status: 'closed' },
        });
        /**
         * 关掉就要结算 —— 这里原来只改状态。
         *
         * 班委活动结束后第一件事就是打开详情页看谁到了，于是这条「懒清扫」
         * 才是最常走到的关闭路径，而它不结算：12-6 周日自习下午就是这样
         * 停在 closed + 未结算，班委在结算中心只看到一条待结算，不知道原因。
         * 异步触发，别让详情页等结算；失败也不影响打开。
         */
        void this.settle.settleAuto(activity.id).catch(() => {
          /* 结算失败不影响详情页；班委仍可在结算中心手动补 */
        });
      }
    }
    return activity;
  }

  private async findVisible(rawId: string, ctx: AuthContext): Promise<Activity> {
    const activity = await this.findActivityOrThrow(rawId);
    this.assertMember(activity.classCode, ctx);
    return activity;
  }

  checkinPolicyOf(activity: Activity): CheckinPolicy {
    return normalizeCheckinPolicy(activity.policy);
  }

  // ---------------------------------------------------------------- 列表

  /** 列表的班级可见范围：平台管理员不限；其余只能看自己工作区 */
  private scopeForRead(classCode: string | undefined, ctx: AuthContext): string[] | null {
    if (classCode) {
      if (ctx.platform) return [classCode];
      if (!this.roleIn(ctx, classCode)) {
        throw new ForbiddenException({ code: 'forbidden_class', message: '你不在该班级工作区，无法查看活动' });
      }
      return [classCode];
    }
    if (ctx.platform) return null;
    return ctx.workspaces.map((w) => w.slug);
  }

  /**
   * 把「已经过了签退截止」的 open 活动自动关掉。
   *
   * 时间点 = endAt + windowMin（签退窗口末尾）。到这个点之后再有签到也没有意义，
   * 所以不需要班委手动点「结束活动」。
   *
   * 为什么用「读时懒清扫」而不是定时任务：
   *   1) 生产没有装 @nestjs/schedule，加 cron 要动依赖和进程模型；
   *   2) 懒清扫只在有人读列表/详情时触发，零额外开销，也没有「进程挂了任务不跑」的问题；
   *   3) 判定只依赖 endAt 与 policy.windowMin，纯函数、可重复执行。
   */
  /** 签到活动建出来该是 open 还是 draft：看签到窗口是否已经开 */
  private initialStatus(
    dto: { checkinEnabled?: boolean; publishNow?: boolean; startAt: Date },
    policy: ReturnType<typeof normalizeCheckinPolicy>,
  ): 'open' | 'draft' {
    if (dto.checkinEnabled === false) {
      return dto.publishNow ? 'open' : 'draft';
    }
    const windowMin = policy.windowMin ?? 15;
    const opensAt = dto.startAt.getTime() - windowMin * 60_000;
    return opensAt <= Date.now() ? 'open' : 'draft';
  }

  /**
   * 到点自动打开：把签到窗口已经开启的 draft 翻成 open。
   *
   * 和 sweepExpired 是一对 —— 一个负责「过期自动关」，一个负责「到点自动开」，
   * 班委提前把一整周的签到建好之后就不需要再回来点发布。
   */
  private async sweepPending(classCodeIn?: string[]): Promise<void> {
    const now = Date.now();
    const candidates = await this.prisma.activity.findMany({
      where: {
        status: 'draft',
        checkinEnabled: true,
        ...(classCodeIn ? { classCode: { in: classCodeIn } } : {}),
      },
      select: { id: true, startAt: true, policy: true },
    });
    if (candidates.length === 0) return;

    const ready: bigint[] = [];
    for (const a of candidates) {
      const { windowMin } = normalizeCheckinPolicy(a.policy);
      const opensAt = a.startAt.getTime() - (windowMin ?? 15) * 60_000;
      if (opensAt <= now) ready.push(a.id);
    }
    if (ready.length === 0) return;

    await this.prisma.activity.updateMany({
      where: { id: { in: ready }, status: 'draft' },
      data: { status: 'open' },
    });
  }

  private async sweepExpired(classCodeIn?: string[]): Promise<void> {
    const now = Date.now();
    const candidates = await this.prisma.activity.findMany({
      where: {
        status: 'open',
        endAt: { lt: new Date(now) },
        ...(classCodeIn ? { classCode: { in: classCodeIn } } : {}),
      },
      select: { id: true, endAt: true, policy: true },
    });
    if (candidates.length === 0) return;

    const expired: bigint[] = [];
    for (const a of candidates) {
      const { windowMin } = normalizeCheckinPolicy(a.policy);
      const cutoff = a.endAt.getTime() + (windowMin ?? 15) * 60_000;
      if (cutoff < now) expired.push(a.id);
    }
    if (expired.length === 0) return;

    await this.prisma.activity.updateMany({
      where: { id: { in: expired }, status: 'open' },
      data: { status: 'closed' },
    });

    /**
     * 关掉就结算。
     *
     * 活动结束后班委通常不会再回来看，靠手动点「结算」的结果就是线上 12 个
     * 已结束活动全部没结算、积分一条没进账。这里关一个结一个，幂等由
     * fingerprint 保证；失败了也不影响列表返回，班委仍可在结算中心手动补。
     */
    for (const id of expired) {
      await this.settle.settleAuto(id);
    }
  }

  /**
   * 定时扫一遍「到点该开」和「过期该关」的活动。
   *
   * 原来 `sweepPending` / `sweepExpired` **只在 `list()` 里**被调用 ——
   * 没人打开活动列表，活动就永远停在 open：draft 不自动发布、
   * 过期的也不关闭，于是 `settleAuto` 永远不跑，积分一条都不进账。
   * 周末/假期没人看列表时，这一整段就是死区。
   *
   * 每 5 分钟一次、全量班级（不传 classCode 即全量）。单次查询走
   * `status='open' + endAt < now` 的索引路径，代价可以忽略。
   */
  @Cron('*/5 * * * *', { timeZone: 'Asia/Shanghai', name: 'activity-sweep' })
  async sweepAll(): Promise<void> {
    const run = async () => {
      try {
        await this.sweepPending();
        await this.sweepExpired();
        await this.settleClosedUnsettled();
      } catch (err) {
        this.log.warn(`定时扫活动失败: ${(err as Error).message}`);
      }
    };
    if (this.locks) {
      await this.locks.runExclusive('cron:activity-sweep', 240_000, run);
    } else {
      await run();
    }
  }

  /**
   * 补结算：**最近关闭**但从没结算上的活动。
   *
   * `sweepExpired` 在关闭那一刻就结算，理论上不会有「closed 但没结算」。
   * 只有进程在两行之间挂掉才会留下残局，所以窗口只开 `CATCHUP_HOURS` 小时。
   *
   * **不要放大这个窗口**：历史活动（比如从旧站导入的、签到数据齐全但从未计分）
   * 一旦被自动补结算，会把所有人按「缺勤/早退」重算一遍 —— 实测 12 个历史活动
   * 会把班级总分从 +380 变成 −465。老数据要不要计分是产品决策，不是定时任务
   * 该替人做的。班委可以在结算中心逐个预览后自己决定。
   */
  private async settleClosedUnsettled(): Promise<void> {
    const cutoff = new Date(Date.now() - CATCHUP_HOURS * 3600_000);
    const rows = await this.prisma.activity.findMany({
      where: {
        status: 'closed',
        endAt: { lt: new Date(), gte: cutoff },
        // 只有考勤类活动才结算；报名类/没开签到的活动结算会把全班记缺勤
        type: { not: 'event' },
        checkinEnabled: true,
        // 一条签到记录都没有 → 这场根本没启用签到，不能按名单全记缺勤
        checkins: { some: {} },
        // 没有 meta 或 meta 里 settledAt 为空 → 没结算过
        OR: [{ scoreMeta: null }, { scoreMeta: { settledAt: null } }],
      },
      select: { id: true, title: true },
      orderBy: { endAt: 'asc' },
      // 一批最多补 50 个，避免一次事务打太久
      take: 50,
    });
    if (rows.length === 0) return;

    let done = 0;
    for (const row of rows) {
      const res = await this.settle.settleAuto(row.id);
      if (res.ok && !res.skipped) done += 1;
      else if (!res.ok) this.log.warn(`补结算失败 ${row.id}「${row.title}」: ${res.reason ?? '未知'}`);
    }
    if (done > 0) this.log.log(`补结算 ${done} 个已关闭活动`);
  }

  async list(query: ListActivitiesQuery, ctx: AuthContext) {
    const scope = this.scopeForRead(query.classCode, ctx);
    await this.sweepPending(scope ?? undefined);
    await this.sweepExpired(scope ?? undefined);

    const where: Prisma.ActivityWhereInput = {};
    if (scope !== null) where.classCode = { in: scope };
    if (query.status) where.status = query.status;
    // 归档的活动不出现在任何列表里；只有显式按 status=archived 查才返回
    else where.status = { not: 'archived' };
    if (query.checkinEnabled !== undefined) where.checkinEnabled = query.checkinEnabled === 'true';
    if (query.signupable === 'true') {
      // 与已有的 q 条件（也走 where.OR）是「与」关系，所以放进 AND 里再包一层 OR
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
        { OR: [{ checkinEnabled: false }, { groups: { some: {} } }] },
      ];
    }
    if (query.from || query.to) {
      where.startAt = {
        ...(query.from ? { gte: query.from } : {}),
        ...(query.to ? { lte: query.to } : {}),
      };
    }
    if (query.q) {
      where.OR = [
        { title: { contains: query.q, mode: 'insensitive' } },
        { code: { contains: query.q, mode: 'insensitive' } },
      ];
    }

    const skip = (query.page - 1) * query.size;
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.activity.count({ where }),
      this.prisma.activity.findMany({
        where,
        orderBy: [{ startAt: 'desc' }, { id: 'desc' }],
        skip,
        take: query.size,
      }),
    ]);

    const ids = rows.map((r) => r.id);
    const counts = ids.length
      ? await this.prisma.checkinRecord.groupBy({
          by: ['activityId'],
          where: {
            activityId: { in: ids },
            direction: 'in',
            status: { in: ['present', 'late', 'early'] },
            /**
             * `checkinCount` 是列表卡上的「已签到」人数，必须和详情统计同口径：
             * 待审（pending）、被驳回/作废的记录都不算到场。漏了这条过滤时，
             * 一条被作废或待审的记录仍会让列表多出一个「已签到」。
             */
            reviewStatus: 'approved',
          },
          _count: { _all: true },
        })
      : [];
    const countBy = new Map(counts.map((c) => [String(c.activityId), c._count._all]));

    /*
      每场的已批假人数。
      列表卡原来只显示「已签到 17 / 31」，而班里 9 个人请了假 ——
      班委看起来像 14 人缺勤。这里补一个计数，卡片上直接写「请假 9」。
      （历史"时段式"假没有 activityId，进不了这张表，属于已知缺口。）
    */
    /**
     * 与 roster.stats 完全同口径的 leaveCount：
     *   · 按活动挂的假 + 与该活动时间窗重叠的时段式假（activityId 为空）
     *   · 同一人同一活动多条假只算一次
     *   · 已有有效/待审签到的人不再计入请假占位（与 mergeLeave 一致）
     * 原先直接 groupBy 整场已批假，会把「已签到又请假」和多条假重复计入。
     */
    const classCodes = [...new Set(rows.map((r) => r.classCode))];
    const [leaves, inRecords] = ids.length
      ? await Promise.all([
          this.prisma.leaveRequest.findMany({
            where: {
              classCode: { in: classCodes },
              status: 'approved',
              OR: [
                { activityId: { in: ids } },
                {
                  activityId: null,
                  startAt: { lte: new Date(Math.max(...rows.map((r) => r.endAt.getTime()))) },
                  endAt: { gte: new Date(Math.min(...rows.map((r) => r.startAt.getTime()))) },
                },
              ],
            },
            select: { activityId: true, personSno: true, classCode: true, startAt: true, endAt: true },
          }),
          this.prisma.checkinRecord.findMany({
            where: {
              activityId: { in: ids },
              direction: 'in',
              reviewStatus: { notIn: ['rejected', 'revoked'] },
            },
            select: { activityId: true, personSno: true, status: true, reviewStatus: true },
          }),
        ])
      : [[], []];
    const accounted = new Map<string, Set<string>>();
    const leaveSeen = new Map<string, Set<string>>();
    const markLeave = (key: string, personSno: string) => {
      if (!leaveSeen.has(key)) leaveSeen.set(key, new Set());
      leaveSeen.get(key)!.add(personSno);
    };
    for (const r of inRecords) {
      const key = String(r.activityId);
      // 与 roster.summarize 同口径：有效 status=leave 记录直接计请假；
      // 待审仍算 accounted（pending 单独计，不计请假占位）。
      if (r.status === 'leave' && r.reviewStatus !== 'pending') markLeave(key, r.personSno);
      if (!accounted.has(key)) accounted.set(key, new Set());
      accounted.get(key)!.add(r.personSno);
    }
    const leaveBy = new Map<string, number>();
    for (const row of rows) {
      const key = String(row.id);
      const taken = accounted.get(key);
      for (const l of leaves) {
        if (l.classCode !== row.classCode) continue;
        const byActivity = l.activityId !== null && l.activityId === row.id;
        const byWindow =
          l.activityId === null && l.startAt <= row.endAt && l.endAt >= row.startAt;
        if (!byActivity && !byWindow) continue;
        if (taken?.has(l.personSno)) continue;
        markLeave(key, l.personSno);
      }
      if (leaveSeen.has(key)) leaveBy.set(key, leaveSeen.get(key)!.size);
    }
    const [members, signupGroups] = await Promise.all([
      this.roster.memberCounts(rows.map((r) => r.classCode)),
      ids.length
        ? this.prisma.signupGroup.findMany({
            where: { activityId: { in: ids } },
            select: {
              activityId: true,
              _count: {
                select: {
                  registrations: { where: { status: { in: ['pending', 'confirmed', 'waitlist'] } } },
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);
    const groupCountBy = new Map<string, number>();
    const signupCountBy = new Map<string, number>();
    for (const g of signupGroups) {
      const key = String(g.activityId);
      groupCountBy.set(key, (groupCountBy.get(key) ?? 0) + 1);
      signupCountBy.set(key, (signupCountBy.get(key) ?? 0) + g._count.registrations);
    }

    return {
      items: rows.map((row) =>
        serializeActivity(row, {
          checkinCount: countBy.get(String(row.id)) ?? 0,
          leaveCount: leaveBy.get(String(row.id)) ?? 0,
          totalMembers: members.get(row.classCode) ?? 0,
          groupCount: groupCountBy.get(String(row.id)) ?? 0,
          signupCount: signupCountBy.get(String(row.id)) ?? 0,
          privileged: this.canOfficer(row.classCode, ctx),
        }),
      ),
      total,
      page: query.page,
      size: query.size,
    };
  }

  // ---------------------------------------------------------------- 详情

  async detail(rawId: string, ctx: AuthContext): Promise<ActivityDetail> {
    const activity = await this.findVisible(rawId, ctx);

    const [stats, groups, records] = await Promise.all([
      this.roster.stats(activity.id, activity.classCode, { startAt: activity.startAt, endAt: activity.endAt }),
      this.loadGroups(activity.id),
      this.prisma.checkinRecord.findMany({
        where: { activityId: activity.id },
        orderBy: { checkedAt: 'desc' },
      }),
    ]);

    const mine = records.find((r) => r.personSno === ctx.user.sno && r.direction === 'in') ?? null;
    const myOut = records.find((r) => r.personSno === ctx.user.sno && r.direction === 'out') ?? null;

    const policy = normalizeCheckinPolicy(activity.policy);
    const phase = resolvePhase(phaseTimingOf(activity.startAt, activity.endAt, policy));
    // 只有 open 且开启签到的活动才接受自助签到/签退（与 assertActivityOpen 同源）
    const acceptsEntries = activity.status === 'open' && activity.checkinEnabled;
    // 签退必须以一条有效（approved）或待审（pending）的签到记录为前提，
    // 与 selfCheckin 的签退前置校验同源：被驳回/作废的签到底不能生成签退。
    const usableCheckin =
      !!mine && (mine.reviewStatus === 'approved' || mine.reviewStatus === 'pending');

    return {
      ...serializeActivity(activity, {
        checkinCount: stats.present + stats.late,
        totalMembers: stats.total,
        groupCount: groups.length,
        signupCount: groups.reduce((n, g) => n + g.confirmed + g.waitlist + g.pending, 0),
        privileged: this.canOfficer(activity.classCode, ctx),
      }),
      stats,
      groups,
      myCheckin: mine ? serializeCheckinRecord(mine) : null,
      phase,
      // 已经签过到就不该再提示「可以签到」——前端虽然自己加了 !mine，
      // 但接口本身不该撒谎（第三方调用方也会看这两个字段）
      /**
       * 活动是否**接受**签到/签退，必须和提交时的闸门（`assertActivityOpen`）
       * 用同一套判断，否则会出现「详情页显示能点、提交却 400」的经典漂移。
       *
       * 能接受的状态只有 `open`；`draft`（还没到点）、`paused`（暂停）、
       * `closed`（手动/自动结束）、`cancelled`、`archived` 一律不行 ——
       * 班委的课后补签退走 `proxy` 分支，那是另一条路，不该由这两个字段表达。
       */
      canCheckin: acceptsEntries && phaseAllowsCheckin(phase) && !mine,
      canCheckout: acceptsEntries && phaseAllowsCheckout(phase) && usableCheckin && !myOut,
      myCheckout: myOut ? serializeCheckinRecord(myOut) : null,
    };
  }

  private async loadGroups(activityId: bigint): Promise<GroupSummary[]> {
    const groups = await this.prisma.signupGroup.findMany({
      where: { activityId },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      include: { registrations: { select: { status: true } } },
    });

    return groups.map((group) => ({
      id: String(group.id),
      name: group.name,
      description: group.description ?? null,
      capacity: group.capacity,
      mode: group.mode,
      sortOrder: group.sortOrder,
      confirmed: group.registrations.filter((r) => r.status === 'confirmed').length,
      waitlist: group.registrations.filter((r) => r.status === 'waitlist').length,
      pending: group.registrations.filter((r) => r.status === 'pending').length,
    }));
  }

  // ---------------------------------------------------------------- 创建

  async create(dto: CreateActivityInput, ctx: AuthContext): Promise<SerializedActivity> {
    this.assertOfficer(dto.classCode, ctx);

    const unit = await this.prisma.orgUnit.findFirst({
      where: { code: dto.classCode, type: 'class' },
      select: { id: true },
    });
    if (!unit) throw new BadRequestException({ code: 'class_not_found', message: '班级不存在' });
    if (dto.endAt.getTime() <= dto.startAt.getTime()) {
      throw new BadRequestException({ code: 'invalid_time', message: '结束时间必须晚于开始时间' });
    }

    const policy = normalizeCheckinPolicy(dto.checkinPolicy);
    /**
     * 开了「定位」就必须有围栏。
     * 没有围栏的定位签到等于「在哪儿都能签」，事后查不出来。
     * 前端弹窗有这个校验，但一键发布/第三方调用会绕过，所以在服务层兜住。
     */
    if (policy.methods.includes('location') && !policy.fence) {
      throw new BadRequestException({
        code: 'fence_required',
        message: '启用「定位」签到必须设置签到范围（围栏）',
      });
    }
    const scorePolicy = normalizeScorePolicy({ category: dto.type, ...(dto.scorePolicy ?? {}) });
    const requestedCode = dto.code?.trim() || '';

    const initialGroups = dto.groups ?? [];
    if (initialGroups.length > 0) {
      const seen = new Set<string>();
      for (const g of initialGroups) {
        if (seen.has(g.name)) {
          throw new BadRequestException({
            code: 'duplicate_group_name',
            message: `初始组别名称重复：「${g.name}」`,
          });
        }
        seen.add(g.name);
      }
    }

    // code 唯一：显式传入被占用时退化为自动编码重试
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const code = attempt === 0 && requestedCode ? requestedCode : generateActivityCode(dto.classCode);
      try {
        const created = await this.prisma.$transaction(async (tx) => {
          const act = await tx.activity.create({
            data: {
              code,
              classCode: dto.classCode,
              type: dto.type,
              title: dto.title,
              description: dto.description ?? null,
              startAt: dto.startAt,
              endAt: dto.endAt,
              status: this.initialStatus(dto, policy),
              checkinEnabled: dto.checkinEnabled ?? true,
              signupMaxGroups: dto.signupMaxGroups ?? 2,
              policy: asJson(policy),
              scorePolicy: asJson(scorePolicy),
              createdBy: ctx.user.sno,
            },
          });
          if (initialGroups.length > 0) {
            await tx.signupGroup.createMany({
              data: initialGroups.map((g, idx) => ({
                activityId: act.id,
                name: g.name,
                description: g.description ?? null,
                capacity: g.capacity,
                mode: g.mode,
                perUserLimit: g.perUserLimit,
                allowWaitlist: g.allowWaitlist,
                mutexKey: g.mutexKey,
                sortOrder: g.sortOrder || idx + 1,
              })),
            });
          }
          return act;
        });
        const totalMembers = (await this.roster.memberCounts([dto.classCode])).get(dto.classCode) ?? 0;
        return serializeActivity(created, {
          checkinCount: 0,
          totalMembers,
          groupCount: initialGroups.length,
          signupCount: 0,
          privileged: true,
        });
      } catch (error) {
        // code 撞车：换自动编码再试；其它错误原样抛出
        if (isUniqueViolation(error)) continue;
        throw error;
      }
    }
    throw new BadRequestException({ code: 'code_conflict', message: '活动编码重复，请稍后重试' });
  }

  // ---------------------------------------------------------------- 复制

  /**
   * 复制活动（`POST /activities/:id/duplicate`）：
   *
   * - **搬运**：title（+「（副本）」）/ type / description / checkinPolicy / scorePolicy / classCode，
   *   以及 `checkinEnabled`、`signupMaxGroups`；`copyGroups` 默认 true，报名组别定义随行复制
   *   （报名记录不复制）；
   * - **不搬**：签到/签退记录、报名记录、积分（都不属于 `Activity` 本体）；
   * - `startAt` / `endAt` 整体后移 7 天，`status` 落 `draft`（草稿不发码、不收签到，避免误开）；
   * - `code` 重新生成（列上有 `@unique`，复用旧 code 会撞唯一约束），撞车时换码重试；
   * - 口令（`policy.passcode`）不带过来：那是现场公布的临时凭证，
   *   复制到新活动等于让旧口令对新活动生效，班委需要时再「轮换口令」即可。
   */
  async duplicate(
    rawId: string,
    ctx: AuthContext,
    options?: { copyGroups?: boolean },
  ): Promise<{ id: string; title: string; status: string; copiedGroups: number }> {
    const source = await this.findActivityOrThrow(rawId);
    this.assertOfficer(source.classCode, ctx);

    const title = `${source.title.slice(0, Math.max(1, TITLE_MAX_LENGTH - DUPLICATE_TITLE_SUFFIX.length))}${DUPLICATE_TITLE_SUFFIX}`;
    const startAt = new Date(source.startAt.getTime() + DUPLICATE_SHIFT_MS);
    const endAt = new Date(source.endAt.getTime() + DUPLICATE_SHIFT_MS);

    const policy = normalizeCheckinPolicy(source.policy);
    const scorePolicy = normalizeScorePolicy(source.scorePolicy);
    const shouldCopyGroups = options?.copyGroups ?? true;
    const sourceGroups = shouldCopyGroups
      ? await this.prisma.signupGroup.findMany({
          where: { activityId: source.id },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        })
      : [];

    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const created = await this.prisma.$transaction(async (tx) => {
          const act = await tx.activity.create({
            data: {
              code: generateActivityCode(source.classCode),
              classCode: source.classCode,
              type: source.type,
              title,
              description: source.description ?? null,
              startAt,
              endAt,
              status: 'draft',
              // `passcode: undefined` 在 JSON.stringify 里被丢掉 → 副本不继承旧口令
              policy: asJson({ ...policy, passcode: undefined }),
              scorePolicy: asJson(scorePolicy),
              checkinEnabled: source.checkinEnabled,
              signupMaxGroups: source.signupMaxGroups,
              createdBy: ctx.user.sno,
            },
          });
          if (sourceGroups.length > 0) {
            await tx.signupGroup.createMany({
              data: sourceGroups.map((g) => ({
                activityId: act.id,
                name: g.name,
                description: g.description,
                capacity: g.capacity,
                mode: g.mode,
                perUserLimit: g.perUserLimit,
                allowWaitlist: g.allowWaitlist,
                mutexKey: g.mutexKey,
                extraFields: g.extraFields === null ? Prisma.JsonNull : (g.extraFields as Prisma.InputJsonValue),
                sortOrder: g.sortOrder,
              })),
            });
          }
          return act;
        });
        return {
          id: String(created.id),
          title: created.title,
          status: created.status,
          copiedGroups: sourceGroups.length,
        };
      } catch (error) {
        // 新 code 撞车：换一个再试；其它错误原样抛出
        if (isUniqueViolation(error)) continue;
        throw error;
      }
    }
    throw new BadRequestException({ code: 'code_conflict', message: '活动编码重复，请稍后重试' });
  }

  // ---------------------------------------------------------------- 更新

  async update(rawId: string, dto: UpdateActivityInput, ctx: AuthContext): Promise<SerializedActivity> {
    const activity = await this.findActivityOrThrow(rawId);
    this.assertOfficer(activity.classCode, ctx);

    const startAt = dto.startAt ?? activity.startAt;
    const endAt = dto.endAt ?? activity.endAt;
    if (endAt.getTime() <= startAt.getTime()) {
      throw new BadRequestException({ code: 'invalid_time', message: '结束时间必须晚于开始时间' });
    }

    const data: Prisma.ActivityUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.startAt !== undefined) data.startAt = dto.startAt;
    if (dto.endAt !== undefined) data.endAt = dto.endAt;
    if (dto.checkinPolicy !== undefined) {
      const merged = normalizeCheckinPolicy(mergeCheckinPolicy(activity.policy, dto.checkinPolicy));
      // 同 create：定位签到必须有围栏，否则等于没校验
      if (merged.methods.includes('location') && !merged.fence) {
        throw new BadRequestException({
          code: 'fence_required',
          message: '启用「定位」签到必须设置签到范围（围栏）',
        });
      }
      data.policy = asJson(merged);
    }
    if (dto.checkinEnabled !== undefined && dto.checkinEnabled !== activity.checkinEnabled) {
      // 把签到活动改成报名活动时，已有签到记录就会失去归属意义（活动不再收签到）
      const recordCount = await this.prisma.checkinRecord.count({ where: { activityId: activity.id } });
      if (recordCount > 0) {
        throw new BadRequestException({
          code: 'has_checkin_records',
          message: `该活动已有 ${recordCount} 条签到记录，不能再切换用途`,
        });
      }
      data.checkinEnabled = dto.checkinEnabled;
    }
    if (dto.scorePolicy !== undefined) {
      data.scorePolicy = asJson(mergeScorePolicy(activity.scorePolicy, dto.scorePolicy));
    }
    if (dto.signupMaxGroups !== undefined) {
      data.signupMaxGroups = dto.signupMaxGroups;
    }

    const updated = await this.prisma.activity.update({ where: { id: activity.id }, data });
    const stats = await this.roster.stats(updated.id, updated.classCode, { startAt: updated.startAt, endAt: updated.endAt });
    return serializeActivity(updated, {
      checkinCount: stats.present + stats.late,
      totalMembers: stats.total,
      privileged: true,
    });
  }

  // ---------------------------------------------------------------- 状态流转

  async setStatus(rawId: string, next: string, ctx: AuthContext): Promise<SerializedActivity> {
    const activity = await this.findActivityOrThrow(rawId);
    this.assertOfficer(activity.classCode, ctx);

    // 同状态视为幂等，不写库也不报错
    if (activity.status === next) {
      const stats = await this.roster.stats(activity.id, activity.classCode, { startAt: activity.startAt, endAt: activity.endAt });
      return serializeActivity(activity, {
        checkinCount: stats.present + stats.late,
        totalMembers: stats.total,
        privileged: true,
      });
    }

    const allowed = ACTIVITY_STATUS_FLOW[activity.status] ?? [];
    if (!allowed.includes(next)) {
      throw new BadRequestException({
        code: 'invalid_transition',
        message:
          `活动状态不能从「${ACTIVITY_STATUS_LABELS[activity.status] ?? activity.status}」` +
          `变更为「${ACTIVITY_STATUS_LABELS[next] ?? next}」`,
      });
    }

    const updated = await this.prisma.activity.update({
      where: { id: activity.id },
      data: { status: next as Activity['status'] },
    });
    /**
     * 关闭即结算，和自动过期 / 读时懒清扫同一口径。
     * 原来手动结束活动只改状态，结算要等下一个 cron（活动 endAt 还没到时
     * 甚至要等到 endAt 之后），期间考勤已定稿但积分还没入账。
     */
    if (updated.status === 'closed') {
      void this.settle.settleAuto(updated.id).catch(() => {
        /* 结算失败不影响状态流转；班委仍可在结算中心手动补 */
      });
    }
    const stats = await this.roster.stats(updated.id, updated.classCode, { startAt: updated.startAt, endAt: updated.endAt });
    return serializeActivity(updated, {
      checkinCount: stats.present + stats.late,
      totalMembers: stats.total,
      privileged: true,
    });
  }

  // ---------------------------------------------------------------- 二维码

  /** 投屏二维码：token 落 CheckinChallenge（限次 + 过期），svg 直接给前端 <img src="data:..."> */
  async issueQrCode(rawId: string, ctx: AuthContext) {
    const activity = await this.findActivityOrThrow(rawId);
    this.assertOfficer(activity.classCode, ctx);
    if (DEAD_STATUSES.includes(activity.status)) {
      throw new BadRequestException({
        code: 'activity_dead',
        message: ACTIVITY_STATUS_MESSAGE[activity.status] ?? '活动已结束，无法操作',
      });
    }

    const roster = await this.roster.roster(activity.classCode);
    const maxUses = Math.max(roster.length, 1);

    // 签发二维码只读策略：不能用「发了码就静默启用扫码通道」的方式改活动配置，
    // 否则班委只是打开看一下二维码，学生的签到方式就变成了「扫码 + 定位」。
    const policy = normalizeCheckinPolicy(activity.policy);
    if (!policy.methods.includes('qr')) {
      throw new BadRequestException({
        code: 'qr_not_enabled',
        message: '这个活动没有开启扫码签到方式，请先在编辑里勾选「二维码」',
      });
    }

    const now = Date.now();
    /**
     * 上界跟着**签退窗口**走，不是 endAt。
     *
     * 原来夹到 `endAt`，于是活动一结束，班委弹窗里那张静态码立刻失效 ——
     * 只开 qr 的活动在 `(endAt, endAt+W]` 这段签退窗口里没有码可扫。
     * （大屏 `live()` 每 30 秒自签新码，不受这个夹取影响。）
     */
    const qrDeadline =
      activity.endAt.getTime() + (policy.allowCheckout ? policy.windowMin * 60_000 : 0);
    const expiresAt = new Date(
      Math.max(now + QR_MIN_TTL_MS, Math.min(qrDeadline, now + QR_TTL_MS)),
    );

    // 顺手清掉过期的旧码，避免 challenge 表无限增长
    await this.prisma.checkinChallenge.deleteMany({
      where: { activityId: activity.id, expiresAt: { lt: new Date(now) } },
    });

    const token = randomToken(18); // 24 字符，< VarChar(64)
    await this.prisma.checkinChallenge.create({
      data: { activityId: activity.id, token, maxUses, usedCount: 0, expiresAt },
    });

    const payload = `${this.webBaseUrl()}/checkin?a=${String(activity.id)}&t=${token}`;
    /**
     * 容错等级 H（≈30% 面积可损坏）—— 投影到教室大屏后是斜着拍的、有反光、
     * 有摩尔纹，M（15%）在手机取景框里经常解不出来。H 让码密一点，但可读性
     * 在真实教室环境里高得多。
     *
     * width 提到 512 也是同一个原因：大屏投出来更锐利，手机拉远也能对上焦。
     */
    const svg = await QRCode.toString(payload, {
      type: 'svg',
      margin: 2,
      width: 512,
      errorCorrectionLevel: 'H',
    });

    return {
      activityId: String(activity.id),
      token,
      maxUses,
      expiresAt,
      payload,
      svg,
    };
  }

  private webBaseUrl(): string {
    const base = process.env.WEB_BASE_URL || process.env.APP_WEB_URL || 'http://localhost:5173';
    return base.replace(/\/+$/, '');
  }

  // ---------------------------------------------------------------- 软删

  async remove(rawId: string, ctx: AuthContext) {
    const activity = await this.findActivityOrThrow(rawId);
    // 删除也是内容操作：班委可删（2026-12-06）。人事任命才需要 class_admin。
    this.assertOfficer(activity.classCode, ctx);

    /**
     * 删除 = **归档**，不是取消（2026-12-07 改）。
     *
     * 原来置成 `cancelled`，而列表只排除 `archived` —— 于是「删掉」的活动
     * 还挂在列表里带个「已取消」徽章，越删越多，班委分不清哪些是真要用的。
     * 置成 `archived` 后：列表默认不返回（只有显式 status=archived 才查得到），
     * 数据、签到记录、积分分录全部保留，需要时还能捞回来。
     */
    if (activity.status !== 'archived') {
      await this.prisma.activity.update({ where: { id: activity.id }, data: { status: 'archived' } });
    }
    return { ok: true, id: String(activity.id), status: 'archived' };
  }
}
