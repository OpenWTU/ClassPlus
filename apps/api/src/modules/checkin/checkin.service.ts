import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import ExcelJS from 'exceljs';
import type { Activity, CheckinRecord } from '@classplus/db';
import { Prisma } from '@classplus/db';
import type { AuthContext, CheckinPolicy } from '@classplus/shared';
import type { CheckinStatus } from '@classplus/db';
import { RealtimePublisher } from '../realtime/realtime.publisher';
import { PrismaService } from '../../prisma/prisma.service';
import { resolvePersonalCode } from './checkin.personal-code';
import { randomToken } from '../../common/crypto';
import { ActivityRosterService, mergeLeave, summarize } from '../activity/roster.service';
import { ActivityService } from '../activity/activity.service';
import { SettleService } from '../score/settle.service';
import {
  ACTIVITY_STATUS_MESSAGE,
  CHECKIN_METHOD_LABELS,
  CHECKIN_STATUS_LABELS,
  DEAD_STATUSES,
} from '../activity/activity.policy';
import {
  BIGINT_MAX,
  formatDateTime,
  formatTimeOfDay,
  formatDateTimeSecond,
  serializeActivity,
  serializeCheckinRecord,
} from '../activity/activity.mapper';
import type {
  BatchMarkInput,
  ManualMarkInput,
  MineQuery,
  OverrideInput,
  OverrideRequestInput,
  OverridesQuery,
  RequestMeta,
  ReviewInput,
  SelfCheckinInput,
} from './checkin.dto';
import { CheckinRiskService, RISK_KIND_LABELS, riskKindLabel } from './checkin.risk';
import { directionLabel, maskIp } from './checkin.mask';
import { evaluateFence, type FenceSpec } from './checkin.geo';
import {
  PHASE_HINTS,
  PHASE_LABELS,
  checkinDeadline,
  isCheckoutOverdue,
  phaseAllowsCheckin,
  phaseAllowsCheckout,
  phaseTimingOf,
  phaseWindows,
  resolvePhase,
  statusForPhase,
  type CheckinPhase,
  type PhaseTiming,
  type PhaseWindows,
} from './checkin.phase';
import {
  earliestOpenFrom,
  evaluateTodo,
  sortTodoItems,
  type TodoItem,
} from './checkin.todo';
import {
  REVIEW_DECISION_LABELS,
  REVIEW_STATUS_LABELS,
  reviewStatusForRisks,
  reviewTransition,
  type ReviewStatus,
} from './checkin.review';
import {
  LIVE_CHALLENGE_TTL_MS,
  LIVE_WINDOW_SECONDS,
  pickReusableLiveChallenge,
} from './checkin.live';

/**
 * 相位统一从 checkin 域导出，活动详情直接 `import { resolvePhase } from '../checkin/checkin.phase'`
 * 或注入 `CheckinService.phaseOf(activity)`，不要各自再算一遍（契约 §1）。
 */
export * from './checkin.phase';
export { REVIEW_STATUS_LABELS, reviewTransition } from './checkin.review';

export const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** 大屏码常量与识别纯函数在 checkin.live.ts；这里保持原有导出名不变 */
export { LIVE_WINDOW_SECONDS } from './checkin.live';
/** 大屏「最近签到」条数 */
export const LIVE_RECENT_LIMIT = 8;
/** 风险线索一次最多返回多少条（列表够班委扫一眼即可，导出另有全量） */
export const RISK_LIST_LIMIT = 500;

/** 共用标签表已含 location / reverse_qr；保留兜底映射，避免历史脏值回显原始枚举 */
const METHOD_LABELS: Record<string, string> = {
  ...CHECKIN_METHOD_LABELS,
  location: '定位',
  reverse_qr: '学生码',
};

/** 二维码 token 在事务里被抢光时抛出，用于回滚已写入的签到记录 */
class ChallengeExhaustedError extends Error {}

/**
 * `policy.methods` 是否开放了某个签到方式。
 * 用字符串数组比较：`@classplus/shared` 的 dist 类型可能滞后于 src（`location` 是后加的），
 * 直接 `.includes('location')` 会在类型层面报错，运行时语义不变。
 */
const methodEnabled = (policy: CheckinPolicy, method: string): boolean =>
  (policy.methods as readonly string[]).includes(method);

const asJson = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** 签到明细的一行：应到人员一定有行，未签到补 absent 占位 */
export interface CheckinDetailRow {
  personSno: string;
  name: string;
  status: string;
  statusLabel: string;
  checkedAt: Date | null;
  method: string | null;
  methodLabel: string | null;
  remark: string | null;
  direction: string;
  recordId: string | null;
  operatorSno: string | null;
  /** true = 名册内无签到记录，服务端补的占位行 */
  placeholder: boolean;
  /**
   * 这一行的人**已经批了本场的假**。
   *
   * 与 `status === 'leave'` 的区别：有签到记录的人也可能是先请假后到场，
   * 这时他就是正常到场，`onLeave` 仍为 true（用于显示"已批假"），
   * 但状态是签到态。
   */
  onLeave?: boolean;
  /** 审批态四态（契约 §3）：pending/approved/rejected/revoked */
  reviewStatus: ReviewStatus;
  reviewStatusLabel: string;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
  /** 定位签到时距围栏圆心米数 / 浏览器上报精度 */
  distM: number | null;
  accuracy: number | null;
  /** 已签退时间；null = 没有有效签退 */
  checkedOutAt: Date | null;
  /**
   * 签退侧的完整留痕。
   *
   * 原来整行只带**签到**记录的 method/distM/accuracy/operatorSno，
   * 签退那句记录虽然存了方式、定位、操作人，却从来没下发过 ——
   * 班委查「谁在门口代签退的」时看不到任何依据。
   */
  outRecordId: string | null;
  outMethod: string | null;
  outMethodLabel: string | null;
  outDistM: number | null;
  outAccuracy: number | null;
  outOperatorSno: string | null;
  outReviewStatus: ReviewStatus | null;
  outReviewStatusLabel: string | null;
  outRemark: string | null;
  /** 已签到但无签退且已过签退截止（早退，只标记不自动改状态） */
  checkoutMissing: boolean;
  /** 掩码后的 IP（`a.b.c.*`）；原始 IP 不出后端（契约 A5） */
  ipMasked: string | null;
  /** 同 deviceHash 的其他人姓名（不含本人） */
  deviceSharedWith: string[];
  /** 该记录关联的 RiskEvent kind（RiskEvent 无 recordId，按人 + 最近时间归属） */
  riskKinds: string[];
}

export interface CheckinListStats {
  present: number;
  late: number;
  leave: number;
  absent: number;
  /** 待审人数（单独计数，不计入 present/late，也不计入 absent） */
  pending: number;
  /** 已作废人数（计入 absent） */
  revoked: number;
  /** 已签退人数 */
  out: number;
  total: number;
}

export interface LiveRecentItem {
  personSno: string;
  displayName: string;
  status: string;
  method: string;
  at: Date;
  /** 签到还是签退 —— 综合大屏要能区分这两类动态 */
  direction: 'in' | 'out';
}

export interface LiveSnapshot {
  activity: {
    id: string;
    code: string;
    title: string;
    status: string;
    startAt: Date;
    endAt: Date;
  };
  phase: CheckinPhase;
  phaseLabel: string;
  phaseHint: string;
  windowSeconds: number;
  /** 当前有效的一次性码；活动非 open 时为空串（码已全部置失效） */
  token: string;
  expiresAt: Date | null;
  payload: string;
  limits: PhaseWindows;
  stats: CheckinListStats;
  recent: LiveRecentItem[];
  /** 签退维度的统计（综合大屏用） */
  checkout: { out: number; early: number; missing: number };
  /** 静态签到口令（契约 A4）：大屏投屏成大字，本接口仅班委可取 */
  /** 口令通道是否已开放（班委据此决定要不要把口令显示出来） */
}

/** POST /activities/:id/checkins/batch 的结果（契约 A2） */
export interface BatchMarkResult {
  ok: boolean;
  direction: 'in' | 'out';
  succeeded: { sno: string; name: string; recordId: string }[];
  failed: { sno: string; reason: string; code: string }[];
  /** 收到的人数（去重后） */
  total: number;
}

/** 补签申请单（契约 A3） */
export interface OverrideItem {
  id: string;
  personSno: string;
  name: string;
  direction: string;
  directionLabel: string;
  status: string;
  statusLabel: string;
  /** 申请原因（存在 `remark` 列） */
  reason: string | null;
  /** 提交时间（记录上没有独立 appliedAt 列，用 checkedAt） */
  submittedAt: Date;
  reviewStatus: ReviewStatus;
  reviewStatusLabel: string;
  /** 代提人（学生自提为 null） */
  operatorSno: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
}

/** GET /activities/:id/risks 一行（契约 A7） */
export interface RiskItem {
  id: string;
  kind: string;
  kindLabel: string;
  level: string;
  personSno: string;
  personName: string;
  at: Date;
  detail: unknown;
}

/** GET /checkin/todo —— 极简模式的「我现在该签什么」快照（学生本人视角） */
export interface CheckinTodoSnapshot {
  /** 服务端当前时间（ISO），前端以它为准做倒计时，不用本地时钟 */
  now: string;
  items: TodoItem[];
  /** 下一个即将开放签到的时刻；没有则 null */
  nextAt: string | null;
}

@Injectable()
export class CheckinService {
  /** 只用来记围栏拒绝的判定依据（见 createRecord 里的 warn） */
  private readonly logger = new Logger('CheckinService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly activities: ActivityService,
    private readonly roster: ActivityRosterService,
    private readonly risk: CheckinRiskService,
    /** 活动关闭后班委补签退时，要重跑结算让积分跟上考勤 */
    private readonly settle: SettleService,
    /**
     * 实时通道（S0 收口后统一入口）。只用来发 `checkin.count`，
     * 大屏与班委页据此实时看到到场人数；失败不影响考勤写入。
     */
    private readonly realtime: RealtimePublisher,
  ) {}

  // ---------------------------------------------------------------- 相位

  /** 活动的相位（契约 §1 的唯一推导点），活动详情复用这一个方法即可 */
  phaseOf(activity: Activity, now: Date = new Date()): CheckinPhase {
    return resolvePhase(this.timingOf(activity), now);
  }

  /** phase 的家庭成员：所有时间边界，前端倒计时/提示用 */
  windowsOf(activity: Activity): PhaseWindows {
    return phaseWindows(this.timingOf(activity));
  }

  private timingOf(activity: Activity, policy?: CheckinPolicy): PhaseTiming {
    const effective = policy ?? this.activities.checkinPolicyOf(activity);
    return phaseTimingOf(activity.startAt, activity.endAt, effective);
  }

  // ---------------------------------------------------------------- 自助签到 / 签退

  /**
   * POST /activities/:id/checkin
   *
   * 裁决顺序（服务端时间是唯一权威）：
   *   1. 班级可见 → 活动状态必须 open 且 checkinEnabled（draft/paused/closed 一律 400 且 message 明确）
   *   2. 相位：签到只在 `checkin`/`late`，签退在 `checkin`/`late`/`checkout`，其余相位 400
   *   3. 幂等：`(activityId, personSno, direction)` 已存在直接返回既有记录
   *   4. 签退前置：必须已有本人 `direction='in'`（approved 或 pending 都算）
   *   5. 名册（policy.enforceRoster）
   *   6. 围栏（仅自助；班委代签不受约束）→ 403 fence_outside / 400 location_required
   *   7. 凭证（challenge token / passcode / 纯坐标）
   *   8. 风控 → 决定 reviewStatus（pending 还是 approved）
   */
  async selfCheckin(
    rawId: string,
    input: SelfCheckinInput,
    ctx: AuthContext,
    meta: RequestMeta,
  ) {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertMember(activity.classCode, ctx);

    const policy = this.activities.checkinPolicyOf(activity);

    const now = new Date();
    let direction = input.direction ?? 'in';

    /**
     * 扫大屏码自动判方向（2026-12-06）。
     *
     * 大屏那张码是活动级的，不分签到/签退；学生扫一次应该完成「此刻该做的那件事」。
     * 而签退自 2026-12-06 起要求凭证，只开 qr 的活动如果学生点了「签退」按钮却没码，
     * 就只能干瞪眼。所以这里补一步：扫码 + 已进入签退窗口 + 已经有签到记录
     * → 当成签退处理，学生扫一次码就把退签了。
     *
     * 只在 direction 是默认值（没显式指定 out）且拿到了 token 时才推：
     * 班委代签、个人反向码、显式 direction=out 都不受影响。
     */
    if (input.token && direction === 'in') {
      const timing0 = this.timingOf(activity, policy);
      /**
       * 只有**真正进入签退段**才把这次扫码当成「退」。
       *
       * 原来这里判的是 `now >= endAt − W`（签退窗口起点）。短活动
       * （时长 < 2W）里那个时刻早于 `checkinEnd = min(startAt+W, endAt)`，
       * 于是 `(endAt−W, checkinEnd]` 这段：方向被翻成 `out`，相位却还是
       * checkin/late → 被 `assertPhaseAllows` 拒绝，学生整个活动期间都签不上，
       * 报的还是「签退已经结束，需要补签请找班委」这种完全误导的话。
       *
       * 现在直接用 `phaseAllowsCheckout(phase)`，与闸门同源，不会再漂移。
       * （注释里原先说「后者从签到一开始就返回 true」是 2026-12-06 之前的口径，
       *  那次已经把它收窄成只有 checkout 段成立。）
       */
      if (phaseAllowsCheckout(resolvePhase(timing0, now))) direction = 'out';
    }

    // 个人反向码：班委扫学生出示的码。学号只能来自**验签通过的令牌**，
    // 不接受客户端直接传 sno（否则等于绕过令牌随便给人签到）。
    let scannedSno: string | null = null;
    if (input.method === 'reverse_qr') {
      this.activities.assertOfficer(activity.classCode, ctx);
      if (!input.userToken) {
        throw new BadRequestException({ code: 'missing_user_token', message: '请扫学生出示的个人码' });
      }
      scannedSno = resolvePersonalCode(input.userToken, now);
      if (scannedSno === ctx.user.sno) {
        // 旧站同一口径：不能给自己代登记
        throw new ForbiddenException({ code: 'self_reverse_scan', message: '不能扫自己的码给自己签到' });
      }
    }

    const proxySno = scannedSno ?? input.sno;
    const proxy = !!proxySno && proxySno !== ctx.user.sno;
    const targetSno = proxy ? (proxySno as string) : ctx.user.sno;

    if (proxy) this.activities.assertOfficer(activity.classCode, ctx);
    // checkinEnabled=false 的前置拦截保留；班委代签退可在活动关闭后补
    this.assertActivityOpen(activity, { proxy, direction });
    if (direction === 'out' && !policy.allowCheckout) {
      throw new BadRequestException({ code: 'checkout_disabled', message: '该活动未开启签退' });
    }

    const timing = this.timingOf(activity, policy);
    const phase = resolvePhase(timing, now);
    this.assertPhaseAllows(timing, phase, direction, proxy, now);

    /**
     * 签退必须有一次对应签到（`docs/spec/checkin.md` §2「先签到才能签退」，API 契约
     * 对「无签到却签退」返回 409）。待审的签到也算数；被驳回/作废的不算。
     *
     * 这里原来会在缺签到记录时自动补一条 `late` 签到，导致详情/todo 的
     * `canCheckout`（要求已有 in 记录）与直接调用接口的可用性不一致。
     * 现在统一以规范为准：缺签到直接拒绝，不再制造补录事实。
     */
    let entry: CheckinRecord | null = null;
    if (direction === 'out') {
      entry = await this.prisma.checkinRecord.findUnique({
        where: {
          activityId_personSno_direction: {
            activityId: activity.id,
            personSno: targetSno,
            direction: 'in',
          },
        },
      });
      if (!entry) {
        throw new ConflictException({
          code: 'checkout_without_checkin',
          message: '还没有签到记录，请先签到再签退',
        });
      }
      if (entry.reviewStatus !== 'approved' && entry.reviewStatus !== 'pending') {
        throw new BadRequestException({
          code: 'checkout_without_checkin',
          message: '签到记录已被驳回或撤销，请先补签到再签退',
        });
      }
    }

    const person = await this.prisma.person.findUnique({
      where: { sno: targetSno },
      select: { sno: true, name: true, status: true },
    });
    if (!person) throw new NotFoundException({ code: 'person_not_found', message: '学号不存在' });
    if (person.status === 'left') {
      throw new BadRequestException({ code: 'person_left', message: '该同学已离班，无法签到' });
    }

    const member = await this.roster.membership(activity.classCode, targetSno);
    if (!member && policy.enforceRoster) {
      throw new ForbiddenException({
        code: 'not_in_roster',
        message: '你不在本次活动应到名单内，无法签到',
      });
    }

    // 围栏：签到与签退**都要**受约束。
    // 只约束签到会留一个洞：人已经走了还能在外地远程签退，出勤就造假了。
    //
    // 三种来源的位置归属不同，判定口径也不同：
    //   - 本人签到/签退：坐标来自本人手机 → 必须校验
    //   - 个人反向码（reverse_qr）：坐标来自**班委手机**（学生把码给班委扫），
    //     校验它等于证明「班委本人在现场」，能挡住班委在家远程扫全班 → 必须校验
    //   - 班委点名代签（manual）：学生可能真的不在场（补录/请假），坐标无从谈起 → 跳过
    const fence = policy.fence;
    const verdict = evaluateFence(fence, { lat: input.lat, lng: input.lng }, input.accuracy);
    const needsFence = !proxy || Boolean(scannedSno);
    if (needsFence && fence) {
      if (!verdict.hasPosition) {
        // 文案按方向区分：签退时提示「需要定位签到」会让人以为自己点错了按钮
        throw new BadRequestException({
          code: 'location_required',
          message:
            direction === 'out'
              ? '签退需要定位，请允许浏览器获取位置后重试'
              : '本活动需要定位签到，请允许浏览器获取位置后重试',
          details: { radius: fence.radius },
        });
      }
      if (verdict.outside) {
        /*
          拒掉的时候把判定依据写进日志。

          原来这里只抛异常，异常过滤器只记 `403 fence_outside`，
          丢掉了「距多少米、精度多少、容差多少」—— 而这三个数才是
          判断"真在圈外"还是"GPS 漂了"的唯一依据。
          2026-12-09 晚排查那次，只能靠翻签到表反推，代价太大。
        */
        this.logger.warn(
          `fence_outside activity=${activity.id} sno=${targetSno} actor=${ctx.user.sno} dir=${direction} ` +
            `distM=${verdict.distM} radius=${fence.radius} accuracy=${input.accuracy ?? 'null'} ` +
            `tolerance=${verdict.tolerance}`,
        );
        throw new ForbiddenException({
          code: 'fence_outside',
          /*
            文案带上"精度"这层意思：学生看到「约 320 米」时第一反应是自己走错了，
            但室内定位偏离几百米是常态。提示重试比提示走路更有用。
          */
          message:
            `你距${direction === 'out' ? '签退' : '签到'}点约 ${verdict.distM} 米，` +
            `超出允许范围（${fence.radius} 米）。室内定位可能偏移，请走到窗边或走廊，` +
            `等几秒再试一次。`,
          details: {
            distM: verdict.distM,
            radius: fence.radius,
            accuracy: input.accuracy ?? null,
            tolerance: verdict.tolerance,
          },
        });
      }
    }

    /**
     * 凭证：班委代签不需要（本身已是授权动作），其余一律要过。
     *
     * 签退与签到**同一套要求**（2026-12-06 定）。原来的口径是「签退免凭证，
     * 反正已经签过到」，那个假设不成立：签完到把手机给别人、或者人提前离场后
     * 在别处补一下，都能刷出「正常出勤」。既然签退直接决定早退/正常与否，
     * 它就该和签到一样证明「此刻本人在场」。
     */
    let method: CheckinMethodName = 'manual';
    let challengeToken: string | null = null;
    if (scannedSno) {
      // 个人反向码：本人在场由「出示自己的签名码」证明，方式要如实记成 reverse_qr，
      // 否则导出里所有代登记都长成 manual，分不清是班委点名还是学生自己亮码。
      method = 'reverse_qr';
    } else if (!proxy) {
      const credential = await this.resolveCredential(activity, policy, input, now, verdict.hasPosition);
      method = credential.method;
      challengeToken = credential.challengeToken;
    }

    /**
     * 「已有记录」的短路放在凭证校验**之后**（2026-12-06 修）。
     *
     * 原来它排在最前面，于是拿一个已经过期的、甚至伪造的 token 也能拿到
     * `duplicated: true` 的成功响应 —— 已经签过的人扫废码看不出任何异常。
     * 现在先验凭证：码废了就老老实实报 `bad_token` / `token_expired`。
     */
    const existing = await this.prisma.checkinRecord.findUnique({
      where: {
        activityId_personSno_direction: { activityId: activity.id, personSno: targetSno, direction },
      },
    });
    if (existing) {
      return { ...this.serializeRecord(existing), duplicated: true, phase, risks: [] as string[] };
    }

    const status: CheckinStatus =
      direction === 'out' ? 'present' : (statusForPhase(phase) ?? 'present');
    const distM = verdict.hasPosition ? verdict.distM : null;
    const accuracy =
      typeof input.accuracy === 'number' && Number.isFinite(input.accuracy)
        ? Math.round(input.accuracy)
        : null;

    // 风控在写库前算：它决定这条记录是否需要班委审批
    const risks = await this.collectRisks(activity, targetSno, input, meta, now, fence);
    let reviewStatus: ReviewStatus = reviewStatusForRisks(risks);
    // 签到待审 → 签退也待审（旧站不变量，避免「签到没审、签退已算数」）
    if (direction === 'out' && entry && entry.reviewStatus === 'pending') reviewStatus = 'pending';

    let record: CheckinRecord;
    try {
      record = await this.prisma.$transaction(async (tx) => {
        const created = await tx.checkinRecord.create({
          data: {
            activityId: activity.id,
            personSno: targetSno,
            displayName: person.name,
            status,
            direction,
            method: method as CheckinRecord['method'],
            checkedAt: now,
            ip: meta.ip ? meta.ip.slice(0, 64) : null,
            deviceHash: input.deviceHash ? input.deviceHash.slice(0, 64) : null,
            operatorSno: proxy ? ctx.user.sno : null,
            remark: null,
            reviewStatus,
            distM,
            accuracy,
          },
        });

        if (challengeToken) {
          await this.consumeChallenge(tx, challengeToken, targetSno, now);
        }
        return created;
      });
    } catch (error) {
      if (error instanceof ChallengeExhaustedError) {
        throw new BadRequestException({
          code: 'token_exhausted',
          message: '二维码使用次数已用尽，请刷新大屏二维码后重新扫码',
        });
      }
      if (isUniqueViolation(error)) {
        // 并发重复签到：返回先落库的那条
        const again = await this.prisma.checkinRecord.findUnique({
          where: {
            activityId_personSno_direction: {
              activityId: activity.id,
              personSno: targetSno,
              direction,
            },
          },
        });
        if (again) {
          return { ...this.serializeRecord(again), duplicated: true, phase, risks: [] as string[] };
        }
      }
      throw error;
    }

    this.resettleIfClosed(activity);
    this.emitCount(activity);

    return { ...this.serializeRecord(record), duplicated: false, phase, risks };
  }

  // ---------------------------------------------------------------- 班委代签/改判

  async manualMark(rawId: string, input: ManualMarkInput, ctx: AuthContext) {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertOfficer(activity.classCode, ctx);

    if (DEAD_STATUSES.includes(activity.status)) {
      throw new BadRequestException({
        code: 'activity_dead',
        message: ACTIVITY_STATUS_MESSAGE[activity.status] ?? '活动已结束，无法登记',
      });
    }

    const person = await this.prisma.person.findUnique({
      where: { sno: input.sno },
      select: { sno: true, name: true },
    });
    if (!person) throw new NotFoundException({ code: 'person_not_found', message: '学号不存在' });

    const policy = this.activities.checkinPolicyOf(activity);
    if (policy.enforceRoster) {
      const member = await this.roster.membership(activity.classCode, input.sno);
      if (!member) {
        throw new BadRequestException({
          code: 'not_in_roster',
          message: '该学号不在本次活动应到名单内',
        });
      }
    }

    /**
     * 代签方向。
     *
     * `in`  → 记签到（present/late/absent 按班委选的状态落库）
     * `out` → 记签退，状态恒为 present（签退本身不代表迟到）
     *
     * 代签退的前提是「确实来过」：没有签到记录时要么补一条，要么拒绝。
     * 这里选**拒绝并提示用「批量代签 → 补签退」以外的路径**更安全 ——
     * 直接造签退会让「缺勤」变成「正常」，而班委未必注意到。
     * 但漏签退恰恰是常态（学生走了没扫），所以允许在**已有签到记录**时补签退。
     */
    const direction = (input.direction ?? 'in') as 'in' | 'out';
    // 纯报名活动（checkinEnabled=false）不接受任何考勤登记，签到方向也不例外；
    // 与 selfCheckin / requestOverride 的 checkin_disabled 闸门保持一致。
    if (!activity.checkinEnabled) {
      throw new BadRequestException({ code: 'checkin_disabled', message: '该活动未开启签到，无法登记' });
    }
    if (direction === 'out') {
      if (!policy.allowCheckout) {
        throw new BadRequestException({
          code: 'checkout_disabled',
          message: '该活动未开启签退，不能代签退',
        });
      }
      const entry = await this.prisma.checkinRecord.findUnique({
        where: {
          activityId_personSno_direction: {
            activityId: activity.id,
            personSno: input.sno,
            direction: 'in',
          },
        },
        select: { reviewStatus: true },
      });
      const validEntry = entry && (entry.reviewStatus === 'approved' || entry.reviewStatus === 'pending');
      if (!validEntry) {
        throw new BadRequestException({
          code: 'checkout_without_checkin',
          message: '这个人没有签到记录，无法代签退；请先补签到',
        });
      }
    }

    // 覆盖前先读原值：班委改判会冲掉学生的真实状态，审计里得留得下来
    const previous = await this.prisma.checkinRecord.findUnique({
      where: {
        activityId_personSno_direction: {
          activityId: activity.id,
          personSno: input.sno,
          direction,
        },
      },
      select: { status: true, checkedAt: true, method: true, operatorSno: true },
    });

    // 签退不承载迟到语义：状态恒为 present
    const status = (direction === 'out' ? 'present' : input.status) as CheckinStatus;

    // 班委代签本身就是授权动作：不受围栏/时间窗约束，直接落 approved
    const record = await this.prisma.checkinRecord.upsert({
      where: {
        activityId_personSno_direction: {
          activityId: activity.id,
          personSno: input.sno,
          direction,
        },
      },
      create: {
        activityId: activity.id,
        personSno: input.sno,
        displayName: person.name,
        status,
        direction,
        method: 'manual',
        checkedAt: new Date(),
        operatorSno: ctx.user.sno,
        remark: input.remark ?? null,
        reviewStatus: 'approved',
      },
      /**
       * 已存在记录时允许覆盖 —— 班委点「标记已签到」的意思就是「我确认他在场」，
       * 不该被时间戳挡住。但**覆盖前的原值必须进审计**（下面 audit 的 before 字段），
       * 否则「学生迟到 10:57」被冲成「正常」之后没有任何痕迹。
       */
      update: {
        displayName: person.name,
        status,
        method: 'manual',
        checkedAt: new Date(),
        operatorSno: ctx.user.sno,
        remark: input.remark ?? null,
        reviewStatus: 'approved',
      },
    });

    await this.audit(
      ctx,
      'checkin.manual_mark',
      String(record.id),
      {
        activityId: String(activity.id),
        personSno: input.sno,
        direction,
        status,
        remark: input.remark ?? null,
      },
      previous
        ? {
            status: previous.status,
            checkedAt: previous.checkedAt,
            method: previous.method,
            operatorSno: previous.operatorSno,
          }
        : null,
    );

    /*
      班委代签/补录同样会改变「算不算到场」。活动已关闭时结算早就跑过了，
      不重算就会出现「考勤显示已签到、积分还是缺勤 −20」。

      注意这里**必须**重算：`manualMark` 是班委在活动结束后补录的主要入口，
      比 `selfCheckin` 的代签分支更常用。
    */
    this.resettleIfClosed(activity);
    this.emitCount(activity);

    return { ...this.serializeRecord(record), duplicated: false, phase: this.phaseOf(activity), risks: [] as string[] };
  }

  // ---------------------------------------------------------------- 改判（只改标记，不改时间）

  /**
   * PATCH /activities/:id/checkins/:rid —— 改判（契约 A1）
   *
   * 与 `manualMark`（代签/补录）**语义不同**：
   * - 这里只改 `status` / `remark`，`checkedAt` / `method` / `operatorSno` 一律不动，
   *   所以「导出里的签到时间」永远还是学生当时打卡的时间；
   * - `reviewedBy` / `reviewedAt` 也不动：那是审批动作的留痕，改判不属于审批。
   *
   * 需要「替没来的人写一条记录」的场景走 `manualMark`，UI 上叫「代签」。
   */
  /**
   * 活动已关闭时，把考勤的变化反映到积分上。
   *
   * ## 为什么必须有这一步
   *
   * 自动结算发生在活动关闭那一刻（`endAt+W`）。此后班委做的任何修正
   * —— 补签退、审批补签、改判状态 —— 都只改了 `checkin_record`，
   * 积分分录还停在结算时的判断上。结果就是：
   *
   *     考勤明细写「已签退」
   *     积分还是「缺签退 −10」
   *     点「重新结算」也没用（指纹变了，但旧分录被去重挡掉）
   *
   * 2026-12-10 的真实案例：梁艳（2026000122）12-07 晚自习签到后
   * 手机卡住签不了退，班委补录的签退记录一直挂在待审。
   * 审批通过后 `review()` 只改了 `reviewStatus`，他账上那条
   * `缺签退 −10` 纹丝不动 —— 审批等于白批。
   *
   * ## 为什么只在 closed 时重算
   *
   * 活动还开着的时候结算根本没发生过，提前跑 `settleAuto` 反而会在
   * 活动进行中就锁死积分。`closed` 是"该有结算了"的唯一信号。
   *
   * 失败只吞掉不抛：重算失败不该让审批/改判本身失败，班委仍可在
   * 结算中心手动补。
   */
  /**
   * 发一条到场计数（fire-and-forget）。
   *
   * ## 为什么每次签到都算一遍
   *
   * 只有一条按 `(activityId, status)` 的聚合查询，索引直出，活动规模是几十人，
   * 代价可以忽略。反过来"维护一个计数缓存"才是坑：缓存一旦漂移，
   * 大屏上的数字就永远跟不上。
   *
   * ## 为什么调用方全都用 void
   *
   * 实时计数是**旁路**：它失败了不能让学生签到失败。
   * 真正的并发合并由 `RealtimePublisher` 做（5 秒窗口）。
   */
  private emitCount(activity: Pick<Activity, 'id' | 'classCode' | 'startAt' | 'endAt'>): void {
    void (async () => {
      try {
        /**
         * 直接复用详情/导出的统计口径，不再自己 groupBy：
         * 原来没有过滤 direction，签退记录（status=present）会被当成第二次到场，
         * 待审/作废记录也会被计入，且没扣请假，推送的 present 可能超过应到人数。
         */
        const stats = await this.roster.stats(activity.id, activity.classCode, {
          startAt: activity.startAt,
          endAt: activity.endAt,
        });
        this.realtime.checkinCount(activity.classCode, {
          activityId: String(activity.id),
          present: stats.present,
          late: stats.late,
          absent: stats.absent,
          total: stats.total,
        });
      } catch {
        /* 实时计数失败不影响考勤写入 */
      }
    })();
  }

  private resettleIfClosed(activity: Activity): void {
    if (activity.status !== 'closed') return;
    void this.settle.settleAuto(activity.id).catch(() => {
      /* 自动重算失败不影响考勤写入；班委仍可在结算中心手动补 */
    });
  }

  async override(rawId: string, rawRid: string, input: OverrideInput, ctx: AuthContext) {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertOfficer(activity.classCode, ctx);

    if (DEAD_STATUSES.includes(activity.status)) {
      throw new BadRequestException({
        code: 'activity_dead',
        message: ACTIVITY_STATUS_MESSAGE[activity.status] ?? '活动已结束，无法改判',
      });
    }

    const rid = parseRecordId(rawRid);
    const record = await this.prisma.checkinRecord.findUnique({ where: { id: rid } });
    if (!record || record.activityId !== activity.id) {
      throw new NotFoundException({ code: 'record_not_found', message: '签到记录不存在' });
    }

    const nextStatus = (input.status ?? record.status) as CheckinStatus;
    // `remark: undefined` = 没传（保留原值）；`remark: null` = 明确清空
    const nextRemark = input.remark === undefined ? record.remark : input.remark;
    const changed = nextStatus !== record.status || nextRemark !== record.remark;

    const updated = changed
      ? await this.prisma.checkinRecord.update({
          // 只写这两列：任何多余字段都可能把签到时间/方式洗掉
          where: { id: record.id },
          data: { status: nextStatus, remark: nextRemark },
        })
      : record;

    await this.audit(
      ctx,
      'checkin.override',
      String(record.id),
      { status: nextStatus, note: input.note ?? null },
      { status: record.status, remark: record.remark },
    );

    /*
      改判把 present 改成 absent 会让扣分变样，反过来也是。
      已结算的活动不重算，积分和考勤就各说各话。

      只在 `changed` 时重算：状态和备注都没变（班委只是点开看了一眼前端点保存）
      就没有必要跑一轮全班结算。
    */
    if (changed) this.resettleIfClosed(activity);
    this.emitCount(activity);

    return {
      ...this.serializeRecord(updated),
      activityId: String(activity.id),
      changed,
      phase: this.phaseOf(activity),
    };
  }

  // ---------------------------------------------------------------- 批量代签

  /**
   * POST /activities/:id/checkins/batch —— 批量代签（契约 A2）
   *
   * 逐人独立：名单外 / 已存在 / 缺签到就签退，各自进 `failed` 并带 reason，
   * 成功的人照常落库（**不是**整体事务，一个坏学号不该让全班白点一次）。
   *
   * 状态固定 `present`、方式 `manual`：批量代签是「到场了，班委补录」，
   * 要记迟到/请假请用单条代签（`manualMark`）或改判（`override`）。
   */
  async batchMark(rawId: string, input: BatchMarkInput, ctx: AuthContext): Promise<BatchMarkResult> {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertOfficer(activity.classCode, ctx);

    // 班委批量代签退不受「活动已关闭」限制（同 checkin() 的口径）
    const allowAfterClose = input.direction === 'out' && activity.status === 'closed';
    if (!allowAfterClose && DEAD_STATUSES.includes(activity.status)) {
      throw new BadRequestException({
        code: 'activity_dead',
        message: ACTIVITY_STATUS_MESSAGE[activity.status] ?? '活动已结束，无法登记',
      });
    }

    const policy = this.activities.checkinPolicyOf(activity);
    const direction = input.direction;
    const now = new Date();

    // 纯报名活动不接受任何考勤登记（与 selfCheckin / manualMark 同口径）
    if (!activity.checkinEnabled) {
      throw new BadRequestException({ code: 'checkin_disabled', message: '该活动未开启签到，无法批量登记' });
    }

    /**
     * 代签退的时间闸门：最早只能到 `endAt - windowMin`。
     *
     * 班委批量点名时很容易把「签退」当「签到」点错，一秒钟给全班刷出 31 条签退记录，
     * 事后只能逐条改判。所以签退方向加个下限：离开签退窗口开始前不许动。
     * 上限故意不设 —— 活动结束后发现有人漏签退，班委要能补。
     */
    if (direction === 'out') {
      // 未开启签退的活动不能通过批量入口绕过策略（manualMark / selfCheckin 都会拒绝）
      if (!policy.allowCheckout) {
        throw new BadRequestException({
          code: 'checkout_disabled',
          message: '该活动未开启签退，不能批量代签退',
        });
      }
      const windowMin = policy.windowMin ?? 15;
      /**
       * 下界与 `assertPhaseAllows` 保持同一个口径：`max(startAt, endAt − W)`。
       * 只用 `endAt − W` 的话，短活动（时长 < W）里这个时刻早于 startAt，
       * 班委会在活动开始前就给整班刷签退，还会补出比活动开始更早的「迟到」记录。
       */
      const openAt = new Date(
        Math.max(activity.startAt.getTime(), activity.endAt.getTime() - windowMin * 60_000),
      );
      if (now.getTime() < openAt.getTime()) {
        const pad = (n: number) => String(n).padStart(2, '0');
        const hm = `${pad(openAt.getHours())}:${pad(openAt.getMinutes())}`;
        throw new BadRequestException({
          code: 'checkout_not_open',
          message: `还没到可以签退的时间（${hm} 之后才能签退）`,
          details: { openAt: openAt.toISOString(), endAt: activity.endAt.toISOString(), windowMin },
        });
      }
    }

    const snos = [...new Set(input.snos.map((sno) => sno.trim()).filter(Boolean))];

    // 200 人以内：一次把要用的数据取齐，避免逐人 3 次查询
    const [persons, roster, existing, entries] = await Promise.all([
      this.prisma.person.findMany({
        where: { sno: { in: snos } },
        select: { sno: true, name: true, status: true },
      }),
      policy.enforceRoster ? this.roster.roster(activity.classCode) : Promise.resolve([]),
      this.prisma.checkinRecord.findMany({
        where: { activityId: activity.id, personSno: { in: snos }, direction },
        select: { personSno: true },
      }),
      direction === 'out'
        ? this.prisma.checkinRecord.findMany({
            where: { activityId: activity.id, personSno: { in: snos }, direction: 'in' },
            select: { personSno: true, reviewStatus: true },
          })
        : Promise.resolve([]),
    ]);

    const personBy = new Map(persons.map((person) => [person.sno, person]));
    const rosterSnos = new Set(roster.map((member) => member.sno));
    const recordedSnos = new Set(existing.map((row) => row.personSno));
    const entryBy = new Map(entries.map((row) => [row.personSno, row]));

    const succeeded: BatchMarkResult['succeeded'] = [];
    const failed: BatchMarkResult['failed'] = [];

    for (const sno of snos) {
      // 每个人一个 try：一个人炸了不能中断整批
      try {
        const person = personBy.get(sno);
        if (!person) {
          failed.push({ sno, code: 'person_not_found', reason: '学号不存在' });
          continue;
        }
        if (person.status === 'left') {
          failed.push({ sno, code: 'person_left', reason: '该同学已离班' });
          continue;
        }
        if (policy.enforceRoster && !rosterSnos.has(sno)) {
          failed.push({ sno, code: 'not_in_roster', reason: '不在本次活动应到名单内' });
          continue;
        }
        if (recordedSnos.has(sno)) {
          failed.push({
            sno,
            code: 'already_recorded',
            reason: '已有该方向的记录，请用「改判」',
          });
          continue;
        }
        /**
         * 代签退同样允许「缺签到」：班委在门口点名签退时，学生可能整节课都迟到、
         * 或者压根忘了签到。人都到现场了，补一条 `late` 比拒绝更有用。
         * 只有人工审核过的 rejected/revoked 才继续拒绝 —— 那是人下的结论。
         */
        let lateBackfill = false;
        if (direction === 'out') {
          const entry = entryBy.get(sno);
          if (!entry) {
            lateBackfill = true;
          } else if (entry.reviewStatus !== 'approved' && entry.reviewStatus !== 'pending') {
            failed.push({
              sno,
              code: 'checkout_without_checkin',
              reason: '签到记录已被驳回或撤销，请先补签到再签退',
            });
            continue;
          }
        }

        const record = await this.prisma.$transaction(async (tx) => {
          if (lateBackfill) {
            await tx.checkinRecord.createMany({
              data: [
                {
                  activityId: activity.id,
                  personSno: sno,
                  displayName: person.name,
                  status: 'late' as CheckinStatus,
                  direction: 'in',
                  method: 'manual',
                  // 与 selfCheckin 的补录一致：班委在活动结束后补签退时，
                  // 自动补出的签到时间不能晚于活动结束。
                  checkedAt: new Date(Math.min(now.getTime(), activity.endAt.getTime())),
                  operatorSno: ctx.user.sno,
                  remark: '代签退时自动补录（未签到）',
                  reviewStatus: 'approved',
                },
              ],
              skipDuplicates: true,
            });
          }
          return tx.checkinRecord.create({
            data: {
              activityId: activity.id,
              personSno: sno,
              displayName: person.name,
              status: 'present' as CheckinStatus,
              direction,
              method: 'manual',
              checkedAt: now,
              operatorSno: ctx.user.sno,
              remark: input.note ?? null,
              reviewStatus: 'approved',
            },
          });
        });
        succeeded.push({ sno, name: person.name, recordId: String(record.id) });
      } catch (error) {
        if (isUniqueViolation(error)) {
          failed.push({
            sno,
            code: 'already_recorded',
            reason: '已有该方向的记录，请用「改判」',
          });
          continue;
        }
        failed.push({ sno, code: 'write_failed', reason: '写入失败，请稍后重试' });
      }
    }

    await this.audit(
      ctx,
      'checkin.batch',
      String(activity.id),
      {
        activityId: String(activity.id),
        direction,
        note: input.note ?? null,
        snos,
        succeeded: succeeded.map((row) => row.sno),
        failed,
      },
      null,
      'activity',
    );

    /*
      整批写完后**只重算一次**。

      `batchMark` 直接写库、不走 `manualMark`，所以不会出现「每成功一人
      就结算一遍全班」的放大。但批量为漏签退的人补录之后，已结算活动的
      积分必须跟上，否则考勤和积分又会脱钩。
    */
    if (succeeded.length > 0) this.resettleIfClosed(activity);
    this.emitCount(activity);

    return {
      ok: failed.length === 0,
      direction,
      succeeded,
      failed,
      total: snos.length,
    };
  }

  // ---------------------------------------------------------------- 审批

  /**
   * POST /activities/:id/checkins/:rid/review
   *
   * 四态流转严格照契约 §3 的表格：approve(pending|rejected) / reject(pending) /
   * revoke(approved|pending) / restore(rejected|revoked)；矩阵之外的组合一律 400。
   * `rejected`（补签被驳回）与 `revoked`（本次打卡作废）语义不同，绝不合并。
   */
  async review(rawId: string, rawRid: string, input: ReviewInput, ctx: AuthContext) {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertOfficer(activity.classCode, ctx);

    const rid = parseRecordId(rawRid);
    const record = await this.prisma.checkinRecord.findUnique({ where: { id: rid } });
    if (!record || record.activityId !== activity.id) {
      throw new NotFoundException({ code: 'record_not_found', message: '签到记录不存在' });
    }
    if (record.personSno === ctx.user.sno) {
      throw new ForbiddenException({ code: 'self_review', message: '不能审批自己的签到记录' });
    }

    const transition = reviewTransition(record.reviewStatus, input.decision);
    if (!transition.ok || !transition.next) {
      throw new BadRequestException({
        code: 'invalid_review_decision',
        message:
          `当前状态「${REVIEW_STATUS_LABELS[record.reviewStatus] ?? record.reviewStatus}」` +
          `不能执行「${REVIEW_DECISION_LABELS[input.decision]}」`,
        details: {
          reviewStatus: record.reviewStatus,
          decision: input.decision,
          allowed: transition.allowed,
        },
      });
    }

    /**
     * 审批是状态机：用「id + 读取时的旧态」做条件更新，
     * 两个班委同时审批（或先通过后作废）时只有一个请求能写成功，
     * 避免后写者基于过期状态覆盖前一次审批。
     */
    const changed = await this.prisma.checkinRecord.updateMany({
      where: { id: record.id, reviewStatus: record.reviewStatus },
      data: {
        reviewStatus: transition.next,
        reviewedBy: ctx.user.sno,
        reviewedAt: new Date(),
        reviewNote: input.note ?? null,
      },
    });
    if (changed.count === 0) {
      throw new ConflictException({
        code: 'review_state_changed',
        message: '该记录的审批状态已变化，请刷新后重试',
      });
    }
    const updated = await this.prisma.checkinRecord.findUniqueOrThrow({ where: { id: record.id } });

    await this.audit(
      ctx,
      'checkin.review',
      String(record.id),
      {
        activityId: String(record.activityId),
        personSno: record.personSno,
        decision: input.decision,
        reviewStatus: transition.next,
        note: input.note ?? null,
      },
      { reviewStatus: record.reviewStatus, reviewedBy: record.reviewedBy, reviewNote: record.reviewNote },
    );

    /*
      审核通过/驳回都会改变「这条记录算不算到场」，已结算的活动必须重算。
      少了这一步，班委批完补签，考勤显示已签、积分还是缺勤（见 resettleIfClosed）。
    */
    this.resettleIfClosed(activity);
    this.emitCount(activity);

    return {
      ...this.serializeRecord(updated),
      activityId: String(activity.id),
      decision: input.decision,
      phase: this.phaseOf(activity),
    };
  }

  // ---------------------------------------------------------------- 补签申请

  /**
   * POST /activities/:id/overrides —— 补签申请（契约 A3）
   *
   * 学生给自己提；带 `sno` 就是班委代提（`assertOfficer` 二次判班）。
   * 落一条 `reviewStatus='pending'` 的记录，走既有 `review` 端点审批：
   * approve → approved（计入到场）/ reject → rejected（不计到场）。
   *
   * 注意：记录上的 `checkedAt` 只能写**提交时刻**——schema 没有 `appliedAt` 列，
   * 而 A1 立的规矩是「时间列不许被管理动作重写」。申请里声明的那个时间
   * 写在 `remark`（申请原因）里，班委审批时看得到，导出里也能区分
   * （method=manual + pending，与自助打卡的 qr/passcode/location 一眼分得开）。
   */
  async requestOverride(rawId: string, input: OverrideRequestInput, ctx: AuthContext) {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertMember(activity.classCode, ctx);

    const proxy = !!input.sno && input.sno !== ctx.user.sno;
    const targetSno = input.sno ?? ctx.user.sno;
    // 学生只能给自己提；替别人提必须班委
    if (proxy) this.activities.assertOfficer(activity.classCode, ctx);

    if (!activity.checkinEnabled) {
      throw new BadRequestException({
        code: 'checkin_disabled',
        message: '该活动只做报名，未开启签到',
      });
    }
    if (DEAD_STATUSES.includes(activity.status)) {
      throw new BadRequestException({
        code: 'activity_dead',
        message: ACTIVITY_STATUS_MESSAGE[activity.status] ?? '活动已结束，无法申请补签',
      });
    }

    const person = await this.prisma.person.findUnique({
      where: { sno: targetSno },
      select: { sno: true, name: true, status: true },
    });
    if (!person) throw new NotFoundException({ code: 'person_not_found', message: '学号不存在' });
    if (person.status === 'left') {
      throw new BadRequestException({ code: 'person_left', message: '该同学已离班，无法申请补签' });
    }

    const policy = this.activities.checkinPolicyOf(activity);
    if (policy.enforceRoster) {
      const member = await this.roster.membership(activity.classCode, targetSno);
      if (!member) {
        throw new BadRequestException({
          code: 'not_in_roster',
          message: '该学号不在本次活动应到名单内',
        });
      }
    }

    const direction = input.direction;
    const existing = await this.prisma.checkinRecord.findUnique({
      where: {
        activityId_personSno_direction: {
          activityId: activity.id,
          personSno: targetSno,
          direction,
        },
      },
    });
    if (existing) {
      throw new ConflictException({
        code: 'already_recorded',
        message: '已有该方向的记录，无需补签；如需更正请联系班委改判',
        details: { recordId: String(existing.id), reviewStatus: existing.reviewStatus },
      });
    }

    // 补签退的前提是当时签过到，否则「签退」是凭空造事实
    if (direction === 'out') {
      // 活动未开启签退时，补签退与 selfCheckin / manualMark / batchMark 同口径直接拒绝，
      // 否则审批通过后会在一场不收集签退的活动里凭空多出一条 out 记录。
      if (!policy.allowCheckout) {
        throw new BadRequestException({
          code: 'checkout_disabled',
          message: '该活动未开启签退，不能申请补签退',
        });
      }
      const entry = await this.prisma.checkinRecord.findUnique({
        where: {
          activityId_personSno_direction: {
            activityId: activity.id,
            personSno: targetSno,
            direction: 'in',
          },
        },
      });
      if (!entry || (entry.reviewStatus !== 'approved' && entry.reviewStatus !== 'pending')) {
        throw new BadRequestException({
          code: 'checkout_without_checkin',
          message: '没有签到记录，无法申请补签退',
        });
      }
    }

    let record: CheckinRecord;
    try {
      record = await this.prisma.checkinRecord.create({
        data: {
          activityId: activity.id,
          personSno: targetSno,
          displayName: person.name,
          status: 'present' as CheckinStatus,
          direction,
          method: 'manual',
          checkedAt: new Date(),
          // 代提人才记 operatorSno；学生自提为 null（区别于班委代签）
          operatorSno: proxy ? ctx.user.sno : null,
          remark: input.reason,
          reviewStatus: 'pending',
        },
      });
    } catch (error) {
      /**
       * 上面已经做了一次「是否已有记录」的预检，但并发/双击时两个请求都可能通过预检；
       * 唯一约束冲突应返回与预检相同的 409，而不是把 Prisma 的 P2002 漏成 500。
       */
      if (isUniqueViolation(error)) {
        const again = await this.prisma.checkinRecord.findUnique({
          where: {
            activityId_personSno_direction: {
              activityId: activity.id,
              personSno: targetSno,
              direction,
            },
          },
        });
        throw new ConflictException({
          code: 'already_recorded',
          message: '已有该方向的记录，无需补签；如需更正请联系班委改判',
          details: again
            ? { recordId: String(again.id), reviewStatus: again.reviewStatus }
            : undefined,
        });
      }
      throw error;
    }

    await this.audit(ctx, 'checkin.override_request', String(record.id), {
      activityId: String(activity.id),
      personSno: targetSno,
      direction,
      reason: input.reason,
      appliedBy: ctx.user.sno,
    });

    return {
      id: String(record.id),
      activityId: String(activity.id),
      personSno: targetSno,
      name: person.name,
      direction,
      directionLabel: directionLabel(direction),
      reason: input.reason,
      reviewStatus: 'pending' as const,
      reviewStatusLabel: REVIEW_STATUS_LABELS.pending,
      submittedAt: record.checkedAt,
    };
  }

  /** GET /activities/:id/overrides —— 补签申请列表（班委，默认只看待审） */
  async listOverrides(rawId: string, query: OverridesQuery, ctx: AuthContext) {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertOfficer(activity.classCode, ctx);

    const rows = await this.prisma.checkinRecord.findMany({
      where: {
        activityId: activity.id,
        // 补签申请与代签共用 method='manual'（schema 冻结，没有独立的申请标记列）：
        // 再叠一个「必须有原因」就足以把二者分开——补签申请 reason 是必填的。
        method: 'manual',
        remark: { not: null },
        ...(query.reviewStatus === 'all' ? {} : { reviewStatus: query.reviewStatus }),
      },
      orderBy: [{ checkedAt: 'asc' }, { id: 'asc' }],
    });

    return {
      activityId: String(activity.id),
      reviewStatus: query.reviewStatus,
      items: rows.map((row) => this.toOverrideItem(row)),
      total: rows.length,
    };
  }

  private toOverrideItem(record: CheckinRecord): OverrideItem {
    return {
      id: String(record.id),
      personSno: record.personSno,
      name: record.displayName,
      direction: record.direction,
      directionLabel: directionLabel(record.direction),
      status: record.status,
      statusLabel: CHECKIN_STATUS_LABELS[record.status] ?? record.status,
      reason: record.remark ?? null,
      submittedAt: record.checkedAt,
      reviewStatus: record.reviewStatus as ReviewStatus,
      reviewStatusLabel: REVIEW_STATUS_LABELS[record.reviewStatus] ?? record.reviewStatus,
      operatorSno: record.operatorSno ?? null,
      reviewedBy: record.reviewedBy ?? null,
      reviewedAt: record.reviewedAt ?? null,
      reviewNote: record.reviewNote ?? null,
    };
  }

  // ---------------------------------------------------------------- 风险线索

  /** GET /activities/:id/risks —— 风险事件列表（班委，契约 A7） */
  async risks(rawId: string, ctx: AuthContext) {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertOfficer(activity.classCode, ctx);
    const items = await this.loadRiskItems(activity);
    return {
      activityId: String(activity.id),
      items,
      total: items.length,
      /** kind → 中文标签，前端别自己再维护一份 */
      labels: RISK_KIND_LABELS,
    };
  }

  private async loadRiskItems(activity: Activity): Promise<RiskItem[]> {
    const events = await this.prisma.riskEvent.findMany({
      where: { activityId: activity.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: RISK_LIST_LIMIT,
    });
    if (events.length === 0) return [];

    const snos = [...new Set(events.map((event) => event.personSno))];
    const persons = await this.prisma.person.findMany({
      where: { sno: { in: snos } },
      select: { sno: true, name: true },
    });
    const nameOf = new Map(persons.map((person) => [person.sno, person.name]));

    return events.map((event) => ({
      id: String(event.id),
      kind: event.kind,
      kindLabel: riskKindLabel(event.kind),
      level: event.level,
      personSno: event.personSno,
      personName: nameOf.get(event.personSno) ?? event.personSno,
      at: event.createdAt,
      detail: event.detail ?? null,
    }));
  }

  // ---------------------------------------------------------------- 明细

  /** GET /activities/:id/checkins —— 应到人员全量，未签到补 absent 占位 */
  async listCheckins(rawId: string, ctx: AuthContext) {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertOfficer(activity.classCode, ctx);

    const policy = this.activities.checkinPolicyOf(activity);
    const now = new Date();
    const timing = this.timingOf(activity, policy);
    const [roster, records, riskEvents, leaveRows] = await Promise.all([
      this.roster.roster(activity.classCode),
      this.prisma.checkinRecord.findMany({
        where: { activityId: activity.id, direction: { in: ['in', 'out'] } },
        orderBy: { checkedAt: 'asc' },
      }),
      this.prisma.riskEvent.findMany({
        where: { activityId: activity.id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, personSno: true, kind: true, createdAt: true },
      }),
      // 本场请假：新数据按活动精确匹配，历史时段式数据按时间重叠兜底
      this.prisma.leaveRequest.findMany({
        where: {
          classCode: activity.classCode,
          status: 'approved',
          OR: [
            { activityId: activity.id },
            { activityId: null, startAt: { lte: activity.endAt }, endAt: { gte: activity.startAt } },
          ],
        },
        select: { personSno: true },
      }),
    ]);
    const leaveSnos = new Set(leaveRows.map((r) => r.personSno));

    // 同设备的人（契约 A5）：一条 SQL 取全部 deviceHash，再按人分组
    const deviceHashes = [
      ...new Set(records.map((record) => record.deviceHash).filter((hash): hash is string => !!hash)),
    ];
    const [devices, extraPersons] = await Promise.all([
      deviceHashes.length
        ? this.prisma.deviceFingerprint.findMany({
            where: { deviceHash: { in: deviceHashes } },
            select: { personSno: true, deviceHash: true },
          })
        : Promise.resolve([]),
      riskEvents.length
        ? this.prisma.person.findMany({
            where: { sno: { in: [...new Set(riskEvents.map((event) => event.personSno))] } },
            select: { sno: true, name: true },
          })
        : Promise.resolve([]),
    ]);
    const snosByDevice = new Map<string, Set<string>>();
    for (const device of devices) {
      const bucket = snosByDevice.get(device.deviceHash) ?? new Set<string>();
      bucket.add(device.personSno);
      snosByDevice.set(device.deviceHash, bucket);
    }
    const nameOf = new Map<string, string>();
    for (const member of roster) nameOf.set(member.sno, member.name);
    for (const record of records) {
      if (record.displayName && !nameOf.has(record.personSno)) {
        nameOf.set(record.personSno, record.displayName);
      }
    }
    for (const person of extraPersons) {
      if (!nameOf.has(person.sno)) nameOf.set(person.sno, person.name);
    }
    const sharedWith = (record: CheckinRecord): string[] => {
      const bucket = record.deviceHash ? snosByDevice.get(record.deviceHash) : undefined;
      if (!bucket) return [];
      return [...bucket]
        .filter((sno) => sno !== record.personSno)
        .map((sno) => nameOf.get(sno) ?? sno)
        .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    };

    // RiskEvent 没有 recordId（schema 冻结），这里按「同人 + 时间最近」归属到具体那条记录：
    // 一条风险事件必然是某次打卡写下的，同人最多两条记录（in/out），最近邻就是写它的那次。
    const recordsOfPerson = new Map<string, CheckinRecord[]>();
    for (const record of records) {
      const bucket = recordsOfPerson.get(record.personSno) ?? [];
      bucket.push(record);
      recordsOfPerson.set(record.personSno, bucket);
    }
    const riskKindsByRecord = new Map<string, string[]>();
    for (const event of riskEvents) {
      const own = recordsOfPerson.get(event.personSno);
      if (!own || own.length === 0) continue;
      let nearest = own[0];
      let nearestDelta = Math.abs(own[0].checkedAt.getTime() - event.createdAt.getTime());
      for (const candidate of own.slice(1)) {
        const delta = Math.abs(candidate.checkedAt.getTime() - event.createdAt.getTime());
        if (delta < nearestDelta) {
          nearest = candidate;
          nearestDelta = delta;
        }
      }
      const key = String(nearest.id);
      const kinds = riskKindsByRecord.get(key) ?? [];
      if (!kinds.includes(event.kind)) kinds.push(event.kind);
      riskKindsByRecord.set(key, kinds);
    }

    const extrasOf = (
      record: CheckinRecord,
      outRecord: CheckinRecord | null,
      checkedOutAt: Date | null,
      checkoutMissing: boolean,
    ) => ({
      checkedOutAt,
      checkoutMissing,
      ipMasked: maskIp(record.ip),
      deviceSharedWith: sharedWith(record),
      riskKinds: riskKindsByRecord.get(String(record.id)) ?? [],
      outRecord,
    });

    const inBySno = new Map<string, CheckinRecord>();
    const outBySno = new Map<string, CheckinRecord>();
    for (const record of records) {
      const bucket = record.direction === 'out' ? outBySno : inBySno;
      if (!bucket.has(record.personSno)) bucket.set(record.personSno, record);
    }

    // 早退只在「开了签退 且 已过签退截止」时才有意义
    const checkoutOverdue = policy.allowCheckout && isCheckoutOverdue(timing, now);
    // 签退记录只有 approved/pending 才算「退过了」；revoked 等于没签退
    const checkoutAtOf = (record: CheckinRecord | undefined): Date | null => {
      if (!record) return null;
      const valid = record.reviewStatus === 'approved' || record.reviewStatus === 'pending';
      return valid ? record.checkedAt : null;
    };
    let outCount = 0;
    for (const record of outBySno.values()) {
      if (checkoutAtOf(record)) outCount += 1;
    }

    const items: CheckinDetailRow[] = roster.map((member) => {
      const record = inBySno.get(member.sno);
      const checkedOutAt = checkoutAtOf(outBySno.get(member.sno));
      if (record) {
        inBySno.delete(member.sno);
        return this.toRow(
          member.sno,
          record.displayName || member.name,
          record,
          // 只标记不改状态：班委可再改判（旧站 checkout_missing 同一语义）
          extrasOf(
            record,
            outBySno.get(member.sno) ?? null,
            checkedOutAt,
            checkoutOverdue && !checkedOutAt && record.reviewStatus === 'approved',
          ),
        );
      }
      return this.emptyRow(member.sno, member.name, leaveSnos.has(member.sno));
    });

    // 名单外的人（关闭 enforceRoster 时可能出现）附在末尾，不丢数据
    for (const record of inBySno.values()) {
      const checkedOutAt = checkoutAtOf(outBySno.get(record.personSno));
      items.push(
        this.toRow(
          record.personSno,
          record.displayName,
          record,
          extrasOf(
            record,
            outBySno.get(record.personSno) ?? null,
            checkedOutAt,
            checkoutOverdue && !checkedOutAt && record.reviewStatus === 'approved',
          ),
        ),
      );
    }

    return {
      activity: {
        id: String(activity.id),
        code: activity.code,
        title: activity.title,
        classCode: activity.classCode,
        status: activity.status,
        type: activity.type,
        startAt: activity.startAt,
        endAt: activity.endAt,
      },
      phase: this.phaseOf(activity, now),
      windows: this.windowsOf(activity),
      items,
      total: items.length,
      stats: this.statsOf(roster.length, records, outCount, leaveSnos),
    };
  }

  // ---------------------------------------------------------------- 大屏

  /**
   * GET /activities/:id/live —— 大屏快照（契约 §4）。
   *
   * 码 30 秒轮换：当前码剩余 < 5s（或不存在/已过期）就签一张新的，
   * `maxUses` = 名册人数，`expiresAt = now + 30s`；消费粒度是「人×码」。
   * 活动非 open 时把该活动所有未过期 challenge 立即置失效（expiresAt = now）。
   */
  async live(rawId: string, ctx: AuthContext): Promise<LiveSnapshot> {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertOfficer(activity.classCode, ctx);

    const now = new Date();
    // 契约 A4：口令投屏是本接口的职责（仅班委可见，本接口本身已是班委专属）
    const policy = this.activities.checkinPolicyOf(activity);

    if (activity.status !== 'open') {
      await this.prisma.checkinChallenge.updateMany({
        where: { activityId: activity.id, expiresAt: { gt: now } },
        data: { expiresAt: now },
      });
    }

    const [roster, inRecords, outRecords, recentRows, liveLeaves] = await Promise.all([
      this.roster.roster(activity.classCode),
      this.prisma.checkinRecord.findMany({
        where: { activityId: activity.id, direction: 'in' },
        select: { personSno: true, status: true, reviewStatus: true },
      }),
      this.prisma.checkinRecord.findMany({
        where: { activityId: activity.id, direction: 'out', reviewStatus: 'approved' },
        // checkedAt 用来算早退（签退时间早于 endAt）
        select: { personSno: true, checkedAt: true },
      }),
      // 综合大屏：签到和签退都算「最近动态」，所以不按 direction 过滤
      this.prisma.checkinRecord.findMany({
        where: { activityId: activity.id, reviewStatus: 'approved' },
        orderBy: { checkedAt: 'desc' },
        take: LIVE_RECENT_LIMIT,
        select: {
          personSno: true,
          displayName: true,
          status: true,
          method: true,
          direction: true,
          checkedAt: true,
        },
      }),
      // 大屏也要显示请假人数，否则「应到 31、到 18、缺 13」会自相矛盾
      this.prisma.leaveRequest.findMany({
        where: {
          classCode: activity.classCode,
          status: 'approved',
          OR: [
            { activityId: activity.id },
            { activityId: null, startAt: { lte: activity.endAt }, endAt: { gte: activity.startAt } },
          ],
        },
        select: { personSno: true },
      }),
    ]);
    const liveLeaveSnos = new Set(liveLeaves.map((r) => r.personSno));

    const challenge =
      activity.status === 'open' ? await this.ensureLiveChallenge(activity, roster.length, now) : null;
    const token = challenge?.token ?? '';
    const phase = this.phaseOf(activity, now);

    return {
      activity: {
        id: String(activity.id),
        code: activity.code,
        title: activity.title,
        status: activity.status,
        startAt: activity.startAt,
        endAt: activity.endAt,
      },
      phase,
      phaseLabel: PHASE_LABELS[phase],
      phaseHint: PHASE_HINTS[phase],
      windowSeconds: LIVE_WINDOW_SECONDS,
      token,
      expiresAt: challenge ? challenge.expiresAt : null,
      payload: token ? `${this.webBaseUrl()}/checkin?a=${String(activity.id)}&t=${token}` : '',
      limits: this.windowsOf(activity),
      stats: this.statsOf(roster.length, inRecords, outRecords.length, liveLeaveSnos),
      // 早退：签退时间早于活动结束。综合大屏要单独列出来
      checkout: {
        out: outRecords.length,
        /**
         * 早退基准要和签退窗口对齐：窗口是 [endAt − W, endAt + W]，
         * 从 endAt − W 就允许签退，所以只有早于那个时刻才算早退。
         * 直接拿 endAt 比会把窗口一开就签退的人全算成早退（见 settle.service 的同款修复）。
         */
        early: outRecords.filter(
          (r) =>
            r.checkedAt.getTime() <
            activity.endAt.getTime() - (policy.windowMin ?? 15) * 60_000,
        ).length,
        missing: Math.max(0, inRecords.filter((r) => r.reviewStatus === 'approved').length - outRecords.length),
      },
      recent: recentRows.map((row) => ({
        personSno: row.personSno,
        displayName: row.displayName,
        status: row.status,
        method: row.method,
        at: row.checkedAt,
        direction: row.direction as 'in' | 'out',
      })),
    };
  }

  /** 取当前有效码；剩余不足 5 秒就换新（契约 §4） */
  private async ensureLiveChallenge(activity: Activity, rosterSize: number, now: Date) {
    // 只认「大屏自己签的、且还在窗口内」的码。
    //
    // 为什么不能只按 `expiresAt > now` 找：
    //   旧站数据迁移进来的 challenge 用的是北京时间裸值，而新站写入的是 UTC 裸值，
    //   两者混在一张表里。一条「北京 19:05 过期」的旧码在 UTC 系统里会被读成
    //   「19:05Z 过期」——凭空多出 8 小时，于是被当成当前有效的码返回，
    //   大屏倒计时就会显示 4 小时这种荒谬数字（实测 15649 SEC）。
    // 加两个约束就能彻底避开：TTL 必须等于大屏窗口、且创建时间在近几分钟内。
    const nowMs = now.getTime();
    const liveFloor = new Date(nowMs - Math.max(LIVE_CHALLENGE_TTL_MS * 2, 60_000));
    /**
     * 候选只负责把「最近签发、马上到期」的码捞出来；是否真的是大屏码还必须
     * 看**签发 TTL**（expiresAt − createdAt）。只按剩余有效期筛会在静态码
     * 签发后的第 31–59 秒把它误当成当前大屏码（静态码最短 TTL 60 秒，
     * 大屏码固定 30 秒）。判定逻辑收在 checkin.live.ts 的纯函数里，有回归测试。
     */
    const candidates = await this.prisma.checkinChallenge.findMany({
      where: {
        activityId: activity.id,
        expiresAt: { gt: now, lte: new Date(nowMs + LIVE_CHALLENGE_TTL_MS) },
        createdAt: { gte: liveFloor },
      },
      orderBy: { id: 'desc' },
      take: 20,
    });
    const current = pickReusableLiveChallenge(candidates, nowMs);
    if (current) return current;

    const expiresAt = new Date(nowMs + LIVE_CHALLENGE_TTL_MS);
    return this.prisma.checkinChallenge.create({
      data: {
        activityId: activity.id,
        token: randomToken(18),
        maxUses: Math.max(rosterSize, 1),
        usedCount: 0,
        expiresAt,
      },
    });
  }

  // ---------------------------------------------------------------- Excel 导出

  /**
   * GET /activities/:id/export.xlsx —— 4 个 sheet（契约 A6）：
   * 签到明细 / 未签到名单 / 统计 / 风险线索。
   *
   * 旧站的「说明」「字段字典」两个文档 sheet 一律不搬：班委要的是能直接
   * 复制到群里的数，不是再读一遍字段含义。导出会写 `checkin.export` 审计，
   * 带 sha256，用来证明「发出去的那份」与「系统里这份」是同一份。
   */
  async exportXlsx(rawId: string, ctx: AuthContext) {
    const activity = await this.activities.findActivityOrThrow(rawId);
    this.activities.assertOfficer(activity.classCode, ctx);

    const detail = await this.listCheckins(rawId, ctx);
    const riskItems = await this.loadRiskItems(activity);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'ClassPlus';
    workbook.created = new Date();

    // 1) 签到明细
    const detailSheet = workbook.addWorksheet('签到明细', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    detailSheet.columns = [
      { header: '学号', key: 'sno', width: 18 },
      { header: '姓名', key: 'name', width: 14 },
      { header: '状态', key: 'status', width: 10 },
      { header: '方向', key: 'direction', width: 8 },
      { header: '签到时间', key: 'checkedAt', width: 22 },
      { header: '签退时间', key: 'checkedOutAt', width: 22 },
      { header: '签到方式', key: 'method', width: 12 },
      { header: '审批状态', key: 'review', width: 10 },
      { header: '审批人', key: 'reviewedBy', width: 14 },
      { header: '备注', key: 'remark', width: 28 },
      { header: '签到距围栏(m)', key: 'distM', width: 14 },
      { header: '签到精度(m)', key: 'accuracy', width: 13 },
      { header: 'IP 掩码', key: 'ip', width: 16 },
      // 签退侧留痕：原来整张表只有签到那一侧，代签退完全查不出依据
      { header: '签退方式', key: 'outMethod', width: 12 },
      { header: '签退距围栏(m)', key: 'outDistM', width: 14 },
      { header: '签退精度(m)', key: 'outAccuracy', width: 13 },
      { header: '签退代签人', key: 'outOperator', width: 14 },
      { header: '签退审批', key: 'outReview', width: 10 },
      { header: '签退备注', key: 'outRemark', width: 24 },
    ];
    for (const row of detail.items) {
      detailSheet.addRow({
        sno: row.personSno,
        name: row.name,
        status: row.statusLabel,
        direction: directionLabel(row.direction),
        checkedAt: formatDateTimeSecond(row.checkedAt),
        checkedOutAt: formatDateTimeSecond(row.checkedOutAt),
        method: row.method ? (METHOD_LABELS[row.method] ?? row.method) : '',
        review: row.reviewStatusLabel,
        reviewedBy: row.reviewedBy ?? '',
        remark: row.remark ?? '',
        distM: row.distM ?? '',
        accuracy: row.accuracy ?? '',
        ip: row.ipMasked ?? '',
        outMethod: row.outMethodLabel ?? '',
        outDistM: row.outDistM ?? '',
        outAccuracy: row.outAccuracy ?? '',
        outOperator: row.outOperatorSno ?? '',
        outReview: row.outReviewStatusLabel ?? '',
        outRemark: row.outRemark ?? '',
      });
    }
    detailSheet.getColumn('sno').numFmt = '@';

    // 2) 未签到名单（只列 status=absent；请假的人不算「未签到」）
    const absentSheet = workbook.addWorksheet('未签到名单', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    absentSheet.columns = [
      { header: '学号', key: 'sno', width: 18 },
      { header: '姓名', key: 'name', width: 14 },
      { header: '状态', key: 'status', width: 10 },
    ];
    for (const row of detail.items) {
      if (row.status !== 'absent') continue;
      absentSheet.addRow({ sno: row.personSno, name: row.name, status: row.statusLabel });
    }
    absentSheet.getColumn('sno').numFmt = '@';

    // 3) 统计
    const stats = detail.stats;
    const checkoutMissing = detail.items.filter((row) => row.checkoutMissing).length;
    const rate = stats.total > 0 ? (stats.present + stats.late) / stats.total : 0;
    const statsSheet = workbook.addWorksheet('统计');
    statsSheet.columns = [
      { header: '指标', key: 'label', width: 16 },
      { header: '数值', key: 'value', width: 12 },
    ];
    const statsRows: [string, number | string][] = [
      ['应到', stats.total],
      ['实到', stats.present],
      ['迟到', stats.late],
      ['请假', stats.leave],
      ['待审', stats.pending],
      ['缺勤', stats.absent],
      ['未签退', checkoutMissing],
    ];
    for (const [label, value] of statsRows) statsSheet.addRow({ label, value });
    const rateRow = statsSheet.addRow({ label: '到场率', value: Math.round(rate * 10000) / 10000 });
    rateRow.getCell('value').numFmt = '0.0%';

    for (const sheet of [detailSheet, absentSheet, statsSheet]) {
      const header = sheet.getRow(1);
      header.font = { bold: true };
      header.alignment = { vertical: 'middle' };
    }

    // 4) 风险线索
    const riskSheet = workbook.addWorksheet('风险线索', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    riskSheet.columns = [
      { header: '学号', key: 'sno', width: 18 },
      { header: '姓名', key: 'name', width: 14 },
      { header: '类型', key: 'kind', width: 14 },
      { header: '时间', key: 'at', width: 22 },
    ];
    for (const item of riskItems) {
      riskSheet.addRow({
        sno: item.personSno,
        name: item.personName,
        kind: item.kindLabel,
        at: formatDateTimeSecond(item.at),
      });
    }
    riskSheet.getColumn('sno').numFmt = '@';
    const riskHeader = riskSheet.getRow(1);
    riskHeader.font = { bold: true };
    riskHeader.alignment = { vertical: 'middle' };

    const buffer = Buffer.from((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
    const digest = createHash('sha256').update(buffer).digest('hex');

    await this.audit(
      ctx,
      'checkin.export',
      String(activity.id),
      { rows: detail.items.length, sha256: digest, sheets: 4, risks: riskItems.length },
      null,
      'activity',
    );

    const safeTitle = detail.activity.title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'activity';
    const stamp = formatDateTime(new Date()).replace(/[-: ]/g, '');
    return {
      buffer,
      filename: `${safeTitle}-签到明细-${stamp}.xlsx`,
    };
  }

  // ---------------------------------------------------------------- 我的签到

  /** GET /checkin/mine?limit=20 */
  async mine(ctx: AuthContext, query: MineQuery) {
    const where: Prisma.CheckinRecordWhereInput = {
      personSno: ctx.user.sno,
      direction: 'in',
      ...(query.status ? { status: query.status } : {}),
      ...(query.classCode ? { activity: { classCode: query.classCode } } : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.checkinRecord.count({ where }),
      this.prisma.checkinRecord.findMany({
        where,
        orderBy: { checkedAt: 'desc' },
        take: query.limit,
        skip: query.offset ?? 0,
        include: {
          activity: {
            select: {
              id: true,
              code: true,
              title: true,
              type: true,
              status: true,
              classCode: true,
              startAt: true,
              endAt: true,
            },
          },
        },
      }),
    ]);

    return {
      items: rows.map((row) => ({
        id: String(row.id),
        activityId: String(row.activityId),
        activityCode: row.activity.code,
        activityTitle: row.activity.title,
        activityType: row.activity.type,
        activityStatus: row.activity.status,
        classCode: row.activity.classCode,
        startAt: row.activity.startAt,
        endAt: row.activity.endAt,
        status: row.status,
        statusLabel: CHECKIN_STATUS_LABELS[row.status] ?? row.status,
        method: row.method,
        methodLabel: METHOD_LABELS[row.method] ?? row.method,
        checkedAt: row.checkedAt,
        remark: row.remark ?? null,
        reviewStatus: row.reviewStatus,
        reviewStatusLabel: REVIEW_STATUS_LABELS[row.reviewStatus] ?? row.reviewStatus,
      })),
      total,
      limit: query.limit,
    };
  }

  /**
   * GET /checkin/todo —— 签到页极简模式的唯一数据源（学生本人视角）。
   *
   * 前端不该自己算相位（算出来的结论必然与提交时的裁决漂移），所以这里一次给出：
   * 现在几点、每个活动处于什么相位、此刻该点哪个按钮、要什么凭证、我签过没有、
   * 以及下一个开放时间。
   *
   * 取数口径：
   *   1. 只要 `checkinEnabled=true` 且 `status='open'`（paused/closed 一律不接受签到）
   *   2. 只要「我」在名册内的活动（`ActivityRosterService` 的应到名单口径）
   *   3. 相位一律走 `phaseTimingOf` / `resolvePhase`，本方法不自己比时间
   *   4. 学生视角：经 `serializeActivity`（privileged=false）同一口径剥掉 passcode
   */
  /**
   * 极简签到页的快照。
   *
   * @param classCodeRaw 可选。传了就**只**看这个班，否则看"我所有工作区"。
   *
   * ## 为什么必须支持收窄（2026-12-09 修）
   *
   * 原来无条件按 `ctx.workspaces` 全取。结果网页切到「测试班」后，
   * 签到页还在显示原班级的倒计时 —— 因为接口返回的仍是所有工作区，
   * 前端只是换了个 queryKey 重新请求，拿到的数据一模一样。
   *
   * App 侧不传这个参数（它要一次看到全部待办），语义保持不变。
   */
  async todo(ctx: AuthContext, classCodeRaw?: string): Promise<CheckinTodoSnapshot> {
    const now = new Date();

    const where: Prisma.ActivityWhereInput = { checkinEnabled: true, status: 'open' };
    if (classCodeRaw) {
      // 越权保护：不是这个班的成员直接拒绝，而不是返回空列表
      this.activities.assertMember(classCodeRaw, ctx);
      where.classCode = classCodeRaw;
    } else if (!ctx.platform) {
      where.classCode = { in: ctx.workspaces.map((w) => w.slug) };
    }

    const activities = await this.prisma.activity.findMany({
      where,
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    });
    if (activities.length === 0) return { now: now.toISOString(), items: [], nextAt: null };

    // 名册按班级各取一次：同一个班的活动共用同一份应到名单
    const classCodes = [...new Set(activities.map((activity) => activity.classCode))];
    const rosters = new Map<string, Set<string>>();
    await Promise.all(
      classCodes.map(async (classCode) => {
        const members = await this.roster.roster(classCode);
        rosters.set(classCode, new Set(members.map((member) => member.sno)));
      }),
    );

    const mine = activities.filter((activity) =>
      rosters.get(activity.classCode)?.has(ctx.user.sno),
    );
    if (mine.length === 0) return { now: now.toISOString(), items: [], nextAt: null };

    // 一次取回我在这批活动里的全部记录（唯一约束保证每人每方向至多一条）
    const records = await this.prisma.checkinRecord.findMany({
      where: { activityId: { in: mine.map((activity) => activity.id) }, personSno: ctx.user.sno },
    });
    /*
      我已获批的请假：决定待办里"还催不催我签到"。
      历史时段式数据 activityId 为空，只能按时间重叠判；
      新数据按 activityId 精确判。
    */
    const myLeaves = await this.prisma.leaveRequest.findMany({
      where: {
        personSno: ctx.user.sno,
        status: 'approved',
        classCode: { in: [...new Set(mine.map((activity) => activity.classCode))] },
      },
      select: { activityId: true, startAt: true, endAt: true },
    });

    const byActivity = new Map<string, CheckinRecord[]>();
    for (const record of records) {
      const key = String(record.activityId);
      const bucket = byActivity.get(key);
      if (bucket) bucket.push(record);
      else byActivity.set(key, [record]);
    }

    const built = mine.map((activity) => {
      const policy = this.activities.checkinPolicyOf(activity);
      const timing = this.timingOf(activity, policy);
      const phase = resolvePhase(timing, now);
      const windows = phaseWindows(timing);

      const rows = byActivity.get(String(activity.id)) ?? [];
      const myIn = rows.find((row) => row.direction === 'in') ?? null;
      const myOut = rows.find((row) => row.direction === 'out') ?? null;

      /**
       * 这场假批了没有。两种数据都要认：
       *   · 新数据按 `activityId` 精确挂
       *   · 历史时段式数据 `activityId` 为空，只能按时间重叠
       */
      const onLeave = myLeaves.some((leave) =>
        leave.activityId
          ? String(leave.activityId) === String(activity.id)
          : leave.startAt <= activity.endAt && leave.endAt >= activity.startAt,
      );

      const verdict = evaluateTodo({ phase, policy, myCheckin: myIn, myCheckout: myOut });

      /**
       * 批了假就不再催签到 —— 这是"请假和签到联动"的核心。
       *
       * 但仍然**接受**他签到（有人请了假还是来了），所以：
       *   · 已经签到的 → 不动 action
       *   · 还没签到的 → action 置 none，并把 reason 说明成假
       * 不清空 `myCheckin`，头部照旧显示已签。
       */
      const leaveBlocks = onLeave && !myIn;

      // 走与学生详情页同一个 mapper（privileged=false → passcode 被置 undefined 后丢弃），
      // 快照本身也不带 policy，口令不可能从这里漏出去。
      const view = serializeActivity(activity);

      const item: TodoItem = {
        activityId: view.id,
        code: view.code,
        title: view.title,
        type: view.type,
        startAt: view.startAt.toISOString(),
        endAt: view.endAt.toISOString(),
        phase,
        action: leaveBlocks ? ('none' as const) : verdict.action,
        onLeave,
        autoRunnable: leaveBlocks ? false : verdict.autoRunnable,
        allowCheckout: policy.allowCheckout,
        requires: leaveBlocks ? null : verdict.requires,
        myCheckin: myIn ? todoRecordRef(myIn) : null,
        myCheckout: myOut ? todoRecordRef(myOut) : null,
        reason: leaveBlocks ? 'on_leave' : verdict.reason,
        windows: {
          openFrom: windows.openFrom.toISOString(),
          lateFrom: windows.lateFrom.toISOString(),
          checkinEnd: windows.checkinEnd.toISOString(),
          /*
            `startAt` 是活动的**上课开始时刻**，和 `openFrom`（提前 W 分钟开放签到）
            不是一回事。Live Update 的进度条要按上课时间推进，就必须拿到它 ——
            之前只有 `openFrom`，客户端只能拿签到窗口当时间轴，
            于是相位一切换（签到中 → 迟到 → 上课）进度条就归零重来，
            看起来完全不像"上课进度"。
          */
          startAt: activity.startAt.toISOString(),
          endAt: windows.endAt.toISOString(),
          lateUntil: windows.lateUntil.toISOString(),
          checkoutEnd: windows.checkoutEnd.toISOString(),
          /*
            签到截止：与 `checkinDeadline()` / `resolvePhase` 同源。
            开签退的到 checkin/late 两段中较晚的结束时刻（常规活动是 `endAt − W`，
            短活动是 `checkinEnd`）；不开签退的到 `endAt + W` 为止 ——
            补签窗口和签退窗口共用同一条边界。
          */
          checkinUntil: checkinDeadline(timing).toISOString(),
        },
      };
      return { item, openFrom: windows.openFrom };
    });

    /*
      过滤掉 `ended` 的活动。
      它们对「我现在该签什么」没有任何意义，只会把快照撑长——实测库里 8 个历史活动
      全部是 ended，如果原样返回，极简页在「没有可签」时还要先遍历完这堆历史。
      漏签由班委在考勤明细的缺勤视图里处理，不需要塞进学生的主路径。
    */
    const active = built.filter((entry) => entry.item.phase !== 'ended');

    return {
      now: now.toISOString(),
      items: sortTodoItems(active.map((entry) => entry.item)),
      nextAt:
        earliestOpenFrom(
          built.map((entry) => ({ phase: entry.item.phase, openFrom: entry.openFrom })),
        )?.toISOString() ?? null,
    };
  }

  // ---------------------------------------------------------------- 内部判定

  private assertActivityOpen(
    activity: Activity,
    allowAfterClose: { proxy: boolean; direction: string } | null = null,
  ): void {
    if (!activity.checkinEnabled) {
      throw new BadRequestException({
        code: 'checkin_disabled',
        message: '该活动只做报名，未开启签到',
      });
    }
    if (activity.status === 'open') return;

    /**
     * 班委代签退不受「活动已自动关闭」限制（2026-12-06 定）。
     *
     * 活动的自动关闭是给列表用的（结束后不再显示），不是数据定稿。班主任
     * 事后翻记录发现有人漏签退，必须还能补 —— 否则只能改数据库。
     * 学生侧不放行：closed 之后学生不能再自助写记录。
     */
    if (
      allowAfterClose?.proxy &&
      allowAfterClose.direction === 'out' &&
      activity.status === 'closed'
    ) {
      return;
    }

    throw new BadRequestException({
      code: 'activity_not_open',
      message: ACTIVITY_STATUS_MESSAGE[activity.status] ?? '活动当前不接受签到',
    });
  }

  /**
   * 相位 → 能不能做这件事。
   * 班委代签（proxy）不受窗口限制，补签是班委的职责。
   */
  private assertPhaseAllows(
    timing: PhaseTiming,
    phase: CheckinPhase,
    direction: string,
    proxy: boolean,
    now: Date = new Date(),
  ): void {
    const windows = phaseWindows(timing);
    const windowMin = Math.max(0, Math.round(timing.windowMin));

    /**
     * 班委代签不受常规窗口约束 —— 课后补录、活动没开也能点名，这是常态。
     * 但**签退方向**必须设下限：代签退会把「未签退」直接抹掉并计入早退/正常，
     * 班委批量点名时把「签退」按成「签到」旁边的按钮，一秒钟刷出整班错误记录。
     *
     * 下限 = endAt - windowMin（签退窗口开启时刻）。上限不设 —— 活动结束后
     * 发现有人漏签退，班委仍要能补。
     */
    if (proxy) {
      if (direction === 'out') {
        /**
         * 下界取 `max(startAt, endAt − W)`。
         *
         * 只用 `endAt − W` 的话，短活动（时长 < W）里这个时刻早于 startAt，
         * 班委可以在活动开始前就代签退，还会补出一条「迟到」签到记录、
         * 时间比活动开始还早。活动没开始就签退本身也不合理。
         */
        const openAt = new Date(
          Math.max(timing.startAt.getTime(), timing.endAt.getTime() - windowMin * 60_000),
        );
        if (now.getTime() < openAt.getTime()) {
          throw new BadRequestException({
            code: 'checkout_not_open',
            message: `还没到可以签退的时间（${formatDateTime(openAt)} 之后才能签退）`,
            details: { openAt: openAt.toISOString(), endAt: timing.endAt.toISOString(), windowMin },
          });
        }
      }
      return;
    }

    if (direction === 'out') {
      /**
       * 签退的时间下限：`endAt - windowMin`（2026-12-06 定）。
       *
       * 原来 `phaseAllowsCheckout` 从签到一开始就放行（checkin/late 相位也算），
       * 理由是「早退得有记录」。代价是活动 11:30 结束、9:41 点一下也能签退成功 ——
       * 班委和学生都会误点，而且事后分不清是真早退还是手滑。
       *
       * 现在统一到「签退窗口」：只有 `endAt - W` 之后才认。真正的提前离场
       * 走班委改判（那是人工作出的结论，比一条自动写入的签退记录可靠）。
       */
      const openAt = new Date(timing.endAt.getTime() - windowMin * 60_000);
      if (now.getTime() < openAt.getTime()) {
        throw new BadRequestException({
          code: 'checkout_not_open',
          message: `签退还没开放，${formatTimeOfDay(openAt)} 以后才能签退`,
          details: { openAt: openAt.toISOString(), endAt: timing.endAt.toISOString(), windowMin },
        });
      }
      if (phaseAllowsCheckout(phase)) return;
      if (phase === 'before') {
        throw new BadRequestException({
          code: 'too_early',
          message: `签退还没开放，${formatTimeOfDay(windows.openFrom)} 开始`,
        });
      }
      throw new BadRequestException({
        code: 'window_closed',
        message: `签退已经结束，需要补签请找班委`,
      });
    }

    if (phaseAllowsCheckin(phase)) return;
    if (phase === 'before') {
      throw new BadRequestException({
        code: 'too_early',
        message:
          `签到还没开放，${formatTimeOfDay(windows.openFrom)} 开始`,
      });
    }
    if (phase === 'checkout') {
      throw new BadRequestException({
        code: 'window_closed',
        message: `签到已经截止，现在只能签退`,
      });
    }
    throw new BadRequestException({
      code: 'window_closed',
      message: `活动已经结束，签到关闭`,
    });
  }

  /**
   * 凭证校验：挑战 token 优先，其次口令，最后「纯定位」。
   * `method='location'` 只认坐标，不需要 token/passcode（契约 §2）。
   */
  private async resolveCredential(
    activity: Activity,
    policy: CheckinPolicy,
    input: SelfCheckinInput,
    now: Date,
    hasPosition: boolean,
  ): Promise<{ method: CheckinMethodName; challengeToken: string | null }> {
    /**
     * 签到方式是**合取**不是析取（2026-12-06 改）。
     *
     * 扫码和定位都开启时，两项都必须满足 —— 只扫码不定位（人可以在宿舍扫
     * 别人发来的码）、或只定位不扫码（截个坐标就能伪造）都不算数。
     * 原来这里是 OR：有 token 就直接 return，定位根本没校验。
     */
    const qrOn = methodEnabled(policy, 'qr');
    const locOn = methodEnabled(policy, 'location');
    const needBoth = qrOn && locOn;

    if (!qrOn && !locOn) {
      throw new BadRequestException({
        code: 'credential_required',
        message: '本场没有开放的签到方式，请找班委代签',
      });
    }

    // ① 扫码校验（开了就必须过）
    let challengeToken: string | null = null;
    if (qrOn) {
      if (!input.token) {
        throw new BadRequestException({
          code: 'credential_required',
          message: needBoth ? '本场需要扫码 + 定位，请先扫大屏上的二维码' : '请扫大屏上的二维码',
        });
      }
      const challenge = await this.prisma.checkinChallenge.findUnique({
        where: { token: input.token },
      });
      if (!challenge || challenge.activityId !== activity.id) {
        throw new BadRequestException({ code: 'bad_token', message: '二维码无效，请重新扫码' });
      }
      if (challenge.expiresAt.getTime() <= now.getTime()) {
        throw new BadRequestException({
          code: 'token_expired',
          message: '二维码已过期，请刷新大屏二维码后重新扫码',
        });
      }
      if (challenge.usedCount >= challenge.maxUses) {
        throw new BadRequestException({
          code: 'token_exhausted',
          message: '二维码使用次数已用尽，请刷新大屏二维码后重新扫码',
        });
      }
      challengeToken = challenge.token;
    }

    // ② 定位校验（开了就必须过；围栏距离已在前面判过，这里只要求「有坐标」）
    if (locOn && !hasPosition) {
      throw new BadRequestException({
        code: 'location_required',
        message: needBoth ? '本场需要扫码 + 定位，请允许获取你的位置' : '请允许定位后重试',
      });
    }

    // 两者都开时仍记 qr：定位是否验过看 distM（有距离就说明拿到坐标了）
    return {
      method: qrOn ? 'qr' : 'location',
      challengeToken,
    };
  }

  /**
   * 「人×码」消费：写 CheckinChallengeUse(challengeId, personSno) 做原子闸门。
   * 唯一键冲突 = 这个人已经用过这张码，**不报错**（一人一方向一记录的唯一约束会兜住重复签到），
   * 也不再重复累加 usedCount。
   *
   * 注意用 `createMany({ skipDuplicates: true })`（PG 的 ON CONFLICT DO NOTHING）而不是
   * `create` + 捕获 P2002：交互式事务里一条语句报错会把整个事务置为 aborted，
   * 捕获异常后继续查询只会拿到 25P02。ON CONFLICT 本身不报错，才能「冲突即忽略」。
   */
  private async consumeChallenge(
    tx: Prisma.TransactionClient,
    token: string,
    personSno: string,
    now: Date,
  ): Promise<void> {
    const challenge = await tx.checkinChallenge.findUnique({ where: { token } });
    if (!challenge) {
      throw new BadRequestException({ code: 'bad_token', message: '二维码无效，请重新扫码' });
    }
    if (challenge.expiresAt.getTime() <= now.getTime()) {
      throw new BadRequestException({
        code: 'token_expired',
        message: '二维码已过期，请刷新大屏二维码后重新扫码',
      });
    }

    const inserted = await tx.checkinChallengeUse.createMany({
      data: [{ challengeId: challenge.id, personSno, usedAt: now }],
      skipDuplicates: true,
    });
    // 该人已用过这张码：照常签到，唯一约束（activity+person+direction）负责幂等
    if (inserted.count === 0) return;

    // 限次消费：只有 usedCount < maxUses 的自增会命中，抢不到就整体回滚
    const bumped = await tx.checkinChallenge.updateMany({
      where: { token, usedCount: { lt: challenge.maxUses } },
      data: { usedCount: { increment: 1 } },
    });
    if (bumped.count === 0) throw new ChallengeExhaustedError();
  }

  private async collectRisks(
    activity: Activity,
    sno: string,
    input: SelfCheckinInput,
    meta: RequestMeta,
    now: Date,
    fence: FenceSpec | undefined,
  ): Promise<string[]> {
    const risks: string[] = [];
    try {
      risks.push(
        ...(await this.risk.recordDevice(activity.id, sno, input.deviceHash, meta.userAgent)),
      );
      risks.push(
        ...(await this.risk.recordFenceOutside(
          activity.id,
          sno,
          fence,
          { lat: input.lat, lng: input.lng },
          input.accuracy,
        )),
      );
      risks.push(...(await this.risk.recordLowAccuracy(activity.id, sno, input.accuracy)));
      risks.push(...(await this.risk.checkImpossibleSpeed(activity.id, sno, now, fence)));
    } catch {
      // 风控失败不影响签到结果
    }
    return [...new Set(risks)];
  }

  /** 统计口径：只统计 approved；pending 单独计数；revoked/rejected/无记录都归 absent */
  private statsOf(
    rosterSize: number,
    records: { personSno: string; status: string; reviewStatus: string; direction?: string }[],
    outCount?: number,
    /**
     * 本场已批准的请假学号。
     *
     * 原来请假人数恒为 0 —— 统计只扫签到记录，从不查 score_leave，
     * 于是「请假 3 人」在界面上永远显示 0，缺勤人数也把这 3 人算了进去。
     */
    leaveSnos?: Set<string>,
  ): CheckinListStats {
    const first = new Map<string, { personSno: string; status: string; reviewStatus: string }>();
    for (const record of records) {
      if (record.direction && record.direction !== 'in') continue;
      if (!first.has(record.personSno)) {
        first.set(record.personSno, record);
      }
    }

    const approved = [...first.values()].filter((record) => record.reviewStatus === 'approved');
    const counted = summarize(approved);

    let pending = 0;
    let revoked = 0;
    for (const record of first.values()) {
      if (record.reviewStatus === 'pending') pending += 1;
      else if (record.reviewStatus === 'revoked') revoked += 1;
    }

    // 请假并入四档（与活动统计接口共用同一个纯函数，避免口径再次漂移）。
    // 传全部 in 记录而不是只传 approved：待审的人已经单独计入 pending，
    // 不能再按「请假占位」加一次 leave，否则两项相加会超过应到人数。
    const merged = mergeLeave(counted, [...first.values()], leaveSnos ?? []);
    const leave = merged.leave;

    /*
      请假**不算到场**。
      原来写成 present + late + leave，是把"请假"混进"来了"，
      班委看到"到场 25/31"会以为人都到了，实际上 3 个是补不了课的假。
      与上面注释"请假的人既不算到场也不算缺勤"保持一致。
    */
    const attended = counted.present + counted.late;
    const total = Math.max(rosterSize, 0);
    return {
      ...counted,
      leave,
      pending,
      revoked,
      out: outCount ?? 0,
      total,
      /*
        待审计入 pending 不算缺席（旧站不变量）；revoked/rejected 与「根本没来」都归 absent。

        请假也要从 absent 里扣掉：原来只从 attended 里排除假、
        却仍用 `total - attended - pending` 算缺席 ——
        结果「请假 9 人」同时被算成「缺勤 9 人」，两者相加超过总人数。
      */
      absent: Math.max(0, total - attended - pending - leave),
    };
  }

  private serializeRecord(record: CheckinRecord) {
    return {
      ...serializeCheckinRecord(record),
      methodLabel: METHOD_LABELS[record.method] ?? record.method,
      reviewStatus: record.reviewStatus,
      reviewStatusLabel: REVIEW_STATUS_LABELS[record.reviewStatus] ?? record.reviewStatus,
      reviewedBy: record.reviewedBy ?? null,
      reviewedAt: record.reviewedAt ?? null,
      reviewNote: record.reviewNote ?? null,
      distM: record.distM ?? null,
      accuracy: record.accuracy ?? null,
    };
  }

  /**
   * 名册内但没签到的那一行。
   *
   * `onLeave = true` 时**状态直接是请假**，不是"未签到"——
   * 原来请假只进了统计，行仍显示"未签到"，
   * 于是班委在列表里看到 3 个未签到、统计却说"请假 3"，
   * 两条信息对不上，班委只能挨个点开问。
   */
  private emptyRow(personSno: string, name: string, onLeave = false): CheckinDetailRow {
    return {
      personSno,
      name,
      // 批了假的人不该被当成"未签到"：报表、催签、导出全靠这个字段
      status: onLeave ? 'leave' : 'absent',
      statusLabel: onLeave ? CHECKIN_STATUS_LABELS.leave : CHECKIN_STATUS_LABELS.absent,
      onLeave: onLeave || undefined,
      checkedAt: null,
      method: null,
      methodLabel: null,
      remark: null,
      direction: 'in',
      recordId: null,
      operatorSno: null,
      placeholder: true,
      reviewStatus: 'approved',
      reviewStatusLabel: REVIEW_STATUS_LABELS.approved,
      reviewedBy: null,
      reviewedAt: null,
      reviewNote: null,
      distM: null,
      accuracy: null,
      checkedOutAt: null,
      // 占位行本来就没签到，谈不上「已签到未签退」
      checkoutMissing: false,
      // 没有记录就没有 IP / 设备 / 风险可谈
      ipMasked: null,
      deviceSharedWith: [],
      riskKinds: [],
      outRecordId: null,
      outMethod: null,
      outMethodLabel: null,
      outDistM: null,
      outAccuracy: null,
      outOperatorSno: null,
      outReviewStatus: null,
      outReviewStatusLabel: null,
      outRemark: null,
    };
  }

  private toRow(
    personSno: string,
    name: string,
    record: CheckinRecord,
    extras: {
      checkedOutAt: Date | null;
      checkoutMissing: boolean;
      ipMasked: string | null;
      deviceSharedWith: string[];
      riskKinds: string[];
      outRecord?: CheckinRecord | null;
    },
  ): CheckinDetailRow {
    const out = extras.outRecord ?? null;
    return {
      personSno,
      name: name || record.displayName,
      status: record.status,
      statusLabel: CHECKIN_STATUS_LABELS[record.status] ?? record.status,
      checkedAt: record.checkedAt,
      method: record.method,
      methodLabel: METHOD_LABELS[record.method] ?? record.method,
      remark: record.remark ?? null,
      direction: record.direction,
      recordId: String(record.id),
      operatorSno: record.operatorSno ?? null,
      placeholder: false,
      reviewStatus: record.reviewStatus,
      reviewStatusLabel: REVIEW_STATUS_LABELS[record.reviewStatus] ?? record.reviewStatus,
      reviewedBy: record.reviewedBy ?? null,
      reviewedAt: record.reviewedAt ?? null,
      reviewNote: record.reviewNote ?? null,
      distM: record.distM ?? null,
      accuracy: record.accuracy ?? null,
      checkedOutAt: extras.checkedOutAt,
      checkoutMissing: extras.checkoutMissing,
      // 签退侧留痕：方式 / 定位 / 代签人 / 审批态 / 备注
      outRecordId: out ? String(out.id) : null,
      outMethod: out?.method ?? null,
      outMethodLabel: out ? (METHOD_LABELS[out.method] ?? out.method) : null,
      outDistM: out?.distM ?? null,
      outAccuracy: out?.accuracy ?? null,
      outOperatorSno: out?.operatorSno ?? null,
      outReviewStatus: out?.reviewStatus ?? null,
      outReviewStatusLabel: out
        ? (REVIEW_STATUS_LABELS[out.reviewStatus] ?? out.reviewStatus)
        : null,
      outRemark: out?.remark ?? null,
      ipMasked: extras.ipMasked,
      deviceSharedWith: extras.deviceSharedWith,
      riskKinds: extras.riskKinds,
    };
  }

  private webBaseUrl(): string {
    const base = process.env.WEB_BASE_URL || process.env.APP_WEB_URL || 'http://localhost:5173';
    return base.replace(/\/+$/, '');
  }

  /**
   * 审计：审批/代签/改判/批量/导出都是管理动作，必须留痕。
   * 默认 targetType='checkin_record'（逐条记录）；批量与导出针对整场活动，传 'activity'。
   */
  private async audit(
    ctx: AuthContext,
    action: string,
    targetId: string,
    after: Record<string, unknown>,
    before?: Record<string, unknown> | null,
    targetType = 'checkin_record',
  ): Promise<void> {
    const data: Prisma.AuditLogCreateInput = {
      actorSno: ctx.user.sno,
      action,
      targetType,
      targetId,
      after: asJson(after),
    };
    if (before) data.before = asJson(before);
    await this.prisma.auditLog.create({ data });
  }
}

type CheckinMethodName = 'qr' | 'passcode' | 'manual' | 'location' | 'reverse_qr';

/**
 * 极简快照里的「我的记录」只给三件套：状态 / 签到时间 / 方式。
 * 原始 IP、设备指纹、备注一律不出——极简页只需要「签了没」。
 */
function todoRecordRef(record: CheckinRecord): {
  status: string;
  checkedAt: string;
  method: string;
} {
  return {
    status: record.status,
    checkedAt: record.checkedAt.toISOString(),
    method: record.method,
  };
}

/** 记录 id 只接受纯数字（不要落到 Prisma 的类型错误） */
function parseRecordId(raw: string | undefined): bigint {
  const text = (raw ?? '').trim();
  if (!/^\d{1,19}$/.test(text)) {
    throw new BadRequestException({ code: 'bad_record_id', message: '签到记录 ID 不合法' });
  }
  const id = BigInt(text);
  if (id > BIGINT_MAX) {
    throw new BadRequestException({ code: 'bad_record_id', message: '签到记录 ID 不合法' });
  }
  return id;
}
