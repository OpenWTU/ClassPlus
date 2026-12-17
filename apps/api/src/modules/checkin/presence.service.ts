import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@classplus/db';
import type {
  AuthContext,
  PresenceAck,
  PresenceReport,
  PresenceStatus,
  EnvSample,
  PresenceWindow,
  PresenceWindowsResponse,
} from '@classplus/shared';
import { presenceConfigSchema, PRESENCE_DEFAULTS, roleRank } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { MINUTE_MS, checkinDeadline, phaseTimingOf, phaseWindows } from './checkin.phase';
import { parseActivityId } from '../activity/activity.mapper';

/**
 * 到场证据（presence）服务。
 *
 * ## 这个功能到底在解决什么
 *
 * 现在的签到靠「扫码 + 定位围栏」。两个都不够：
 *   · 二维码可以拍照转发给同学代扫（这是本班最大的漏洞）
 *   · GPS 在楼里误差 30–100 米，150 米围栏基本等于「你在学校里」
 *
 * 而**教室的 WiFi 指纹和 BLE 信标**是真正"在这个房间"的证据：
 *   WiFi 的 BSSID 是路由器 MAC，教室里能扫到就说明人在教室附近；
 *   BLE 信标的 RSSI 更强，几米内就能判定。
 *
 * ## 为什么不做"自动签到"
 *
 * 自动签到一旦误判（隔壁教室、走廊上），错的是**分数**，要人工回滚，
 * 而且学生完全不知道自己被记了什么。所以这里只做三件事：
 *   ① 置信度够高时，给用户「检测到你在教室，一键签到」的提示（他仍然自己点）
 *   ② 存证据供签到时佐证
 *   ③ 记录与证据矛盾时（签了但人不在）标待复核，由班委看
 *
 * ## 采集边界
 *
 * 只在 `openFrom` 到 `checkoutEnd` 之间采。窗口外不采、不传、不留。
 * 这是「证据」与「监视」的分界，也是这功能能被 31 个同学接受的前提 ——
 * 一旦变成全天轨迹，班委里第一个反对的就是你自己。
 */
@Injectable()
export class PresenceService {
  private readonly log = new Logger(PresenceService.name);

  constructor(private readonly prisma: PrismaService) {}

  /* ------------------------------------------------------------------ 窗口 */

  /**
   * `GET /checkin/presence/windows` —— 客户端据此决定什么时候开始/停止采集。
   *
   * 只返回**当前或即将开启**的窗口（提前 10 分钟）。已经结束的不返回 ——
   * 客户端拿到一个过去的窗口没有意义，反而可能误采。
   */
  async windows(ctx: AuthContext): Promise<PresenceWindowsResponse> {
    const now = new Date();
    const scope = ctx.workspaces.map((w) => w.code);
    const lookAhead = new Date(now.getTime() + 10 * MINUTE_MS);

    const activities = await this.prisma.activity.findMany({
      where: {
        classCode: { in: scope },
        checkinEnabled: true,
        status: { notIn: ['archived', 'cancelled'] },
        // 粗筛：结束时间 + 最大窗口（policy.windowMin 上限 600 分钟）之后还在未来的先排除
        endAt: { gte: new Date(now.getTime() - 600 * MINUTE_MS) },
        startAt: { lte: lookAhead },
      },
      select: {
        id: true,
        title: true,
        startAt: true,
        endAt: true,
        policy: true,
      },
      orderBy: { startAt: 'asc' },
      take: 10,
    });

    const windows: PresenceWindow[] = [];
    for (const a of activities) {
      const policy = (a.policy ?? {}) as Record<string, unknown>;
      // policy 是 Json 列（unknown 形状），显式取默认值再交给纯函数 ——
      // 直接传 Record 会丢掉 PhaseTiming 需要的字段类型
      const timing = phaseTimingOf(a.startAt, a.endAt, {
        windowMin: typeof policy.windowMin === 'number' ? policy.windowMin : 15,
        allowCheckout: policy.allowCheckout === true,
      });
      const win = phaseWindows(timing);
      /**
       * 用 `safeParse` 而不是 `parse`（安全审查 M7）。
       *
       * `parse` 会在配置非法时抛异常 → `/checkin/presence/windows`
       * **整个接口 500**。而它返回的是该用户**所有工作区**的窗口，
       * 于是某一个班的某一场活动把 `policy.presence` 写坏，
       * 这个人的签到页就彻底打不开。
       *
       * 坏配置应该降级成默认值（只影响那一个活动），不该拖垮整页。
       */
      const parsedCfg = presenceConfigSchema.safeParse(policy.presence ?? {});
      const cfg = parsedCfg.success ? parsedCfg.data : PRESENCE_DEFAULTS;
      if (!parsedCfg.success) {
        this.log.warn(`活动 ${a.id} 的 presence 配置非法，已回退默认值`);
      }
      const fence = parseFence(policy.fence);
      const allowCheckout = policy.allowCheckout === true;
      /**
       * 签到证据要覆盖**整个还能签到的区间**（与 `resolvePhase` 同源）：
       * 开签退 → 到 checkin/late 两段中较晚的结束时刻（短活动是 `checkinEnd`，
       * 长活动是 `lateUntil`）；不开签退 → 到 `checkoutEnd`（补签窗口末尾）。
       * 之前用 `checkinEnd`（startAt+W）就停了，迟到/补签的人没有证据窗口；
       * 只写 `lateUntil` 又会在短活动里提前截断 checkin 段。
       */
      const checkinUntil = checkinDeadline(timing);

      // 采集区间 = 窗口开启前 1 分钟（给首次扫描预热）~ 窗口关闭
      const inFrom = new Date(win.openFrom.getTime() - MINUTE_MS);
      if (now >= inFrom && now <= checkinUntil) {
        windows.push(buildWindow(a, 'in', inFrom, checkinUntil, cfg, fence));
      }

      // 签退窗口从 checkin 段真正结束的时刻开始，与 in 窗口只在边界相接，
      // 不再提前 1 分钟预热造成 in/out 两个窗口同时被采集
      if (allowCheckout) {
        const outFrom = checkinUntil;
        if (now >= outFrom && now <= win.checkoutEnd) {
          windows.push(buildWindow(a, 'out', outFrom, win.checkoutEnd, cfg, fence));
        }
      }
    }

    return { serverTime: now.toISOString(), windows };
  }

  /* ------------------------------------------------------- 上报与置信度计算 */

  /**
   * `POST /checkin/presence` —— 客户端聚合后上报。
   *
   * 混淆点：同一窗口内客户端可能多次上报（比如每 2 分钟一次）。
   * 这里用 **upsert + 累加** 而不是覆盖 —— 覆盖会丢掉前几次的命中，
   * 出现"明明在教室却置信度掉到 0"的鬼故事。
   */
  /**
   * `POST /checkin/presence/env` —— 存一次环境指纹快照。
   *
   * ## 为什么现在不做判定
   *
   * 判定要靠"同场共识"，而共识需要**足够多的同场样本**才有意义。
   * 所以先把数据攒起来（`consistency` 留空），等一场活动攒够人之后
   * 再跑一遍统计。先采集、后判定，也方便我们拿真实数据校准阈值，
   * 而不是拍脑袋定一个。
   *
   * ## 权限
   *
   * 登录即可，但必须**本人已在该活动有签到记录**才收 ——
   * 否则任何人可以往任意活动灌数据污染共识。
   */
  async envSample(ctx: AuthContext, body: EnvSample): Promise<{ ok: true; stored: boolean }> {
    const activityId = parseActivityId(body.activityId);

    const activity = await this.prisma.activity.findUnique({
      where: { id: activityId },
      select: { id: true, classCode: true, checkinEnabled: true },
    });
    if (!activity) throw new NotFoundException({ code: 'activity_not_found', message: '活动不存在' });
    /**
     * 班级校验与 `report()` 保持同一口径：只看 `ctx.workspaces` 里有没有这个班。
     * PresenceService 只注入了 prisma（没注 ActivityService），所以这里手写，
     * 不去借用别处的 helper —— 两处口径必须一致，写在旁边更好对照。
     */
    if (!ctx.platform && !ctx.workspaces.some((w) => w.code === activity.classCode)) {
      throw new BadRequestException({ code: 'forbidden_class', message: '你不在该活动所属班级' });
    }

    /**
     * 必须已经有对应的签到/签退记录。
     * 这条约束同时挡住两类噪声：
     *   · 没打卡的人乱传（比如脚本刷数据）
     *   · 打卡失败但采集照发（那一条不该进共识）
     */
    const direction = body.windowKind === 'out' ? 'out' : 'in';
    const record = await this.prisma.checkinRecord.findFirst({
      where: { activityId, personSno: ctx.user.sno, direction },
      select: { id: true },
    });
    if (!record) {
      return { ok: true, stored: false };
    }

    const data = {
      capturedAt: new Date(body.capturedAt),
      deviceId: body.deviceId ?? '',
      wifi: body.wifi as unknown as Prisma.InputJsonValue,
      ble: body.ble as unknown as Prisma.InputJsonValue,
      gps: (body.gps ?? null) as unknown as Prisma.InputJsonValue,
      v: body.v,
    };

    await this.prisma.checkinEnvSample.upsert({
      where: {
        activityId_personSno_windowKind: {
          activityId,
          personSno: ctx.user.sno,
          windowKind: direction,
        },
      },
      create: { activityId, personSno: ctx.user.sno, windowKind: direction, ...data },
      // 重复打卡取最新快照；判定结果一并作废，等下一轮重算
      update: { ...data, consistency: null, judgedAt: null },
    });

    return { ok: true, stored: true };
  }

  async report(ctx: AuthContext, body: PresenceReport): Promise<PresenceAck> {
    const activityId = parseActivityId(body.activityId);

    const activity = await this.prisma.activity.findUnique({
      where: { id: activityId },
      select: {
        id: true,
        classCode: true,
        startAt: true,
        endAt: true,
        policy: true,
        checkinEnabled: true,
        status: true,
      },
    });
    if (!activity) {
      throw new NotFoundException({ code: 'activity_not_found', message: '活动不存在' });
    }
    if (!activity.checkinEnabled || activity.status === 'archived' || activity.status === 'cancelled') {
      // 不采了：活动没开签到或已归档
      return { ok: true, confidence: 0, suggestCheckin: false, hint: '该活动未开启签到' };
    }
    const role = ctx.workspaces.find((w) => w.code === activity.classCode);
    if (!role && !ctx.platform) {
      throw new BadRequestException({ code: 'forbidden_class', message: '你不在该活动所属班级' });
    }

    const policy = (activity.policy ?? {}) as Record<string, unknown>;
    const parsedCfg = presenceConfigSchema.safeParse(policy.presence ?? {});
    const cfg = parsedCfg.success ? parsedCfg.data : PRESENCE_DEFAULTS;
    const fence = parseFence(policy.fence);

    const firstSeenAt = new Date(body.firstSeenAt);
    const lastSeenAt = new Date(body.lastSeenAt);
    if (Number.isNaN(firstSeenAt.getTime()) || Number.isNaN(lastSeenAt.getTime())) {
      throw new BadRequestException({ code: 'bad_time', message: '时间格式不正确' });
    }
    if (lastSeenAt < firstSeenAt) {
      throw new BadRequestException({ code: 'bad_time', message: 'lastSeenAt 早于 firstSeenAt' });
    }

    const computed = computeConfidence(body, cfg, fence);

    const existing = await this.prisma.checkinPresence.findUnique({
      where: {
        activityId_personSno_windowKind: {
          activityId,
          personSno: ctx.user.sno,
          windowKind: body.windowKind,
        },
      },
      select: { id: true, wifiMatched: true },
    });

    if (existing) {
      // 累加：命中次数与采样数相加，区间取首末的并集，RSSI 取更强，距离取更近
      const prevMatched = Array.isArray(existing.wifiMatched)
        ? (existing.wifiMatched as unknown[]).map(String)
        : [];
      const merged = [...new Set([...prevMatched, ...(body.wifiMatched ?? [])])].slice(0, 8);

      const prev = await this.prisma.checkinPresence.findUnique({
        where: { id: existing.id },
        select: {
          wifiHits: true,
          wifiTotal: true,
          bleHits: true,
          bleBestRssi: true,
          bestDistM: true,
          gpsCount: true,
          sampleCount: true,
          firstSeenAt: true,
          lastSeenAt: true,
        },
      });

      const wifiHits = (prev?.wifiHits ?? 0) + body.wifiHits;
      const wifiTotal = (prev?.wifiTotal ?? 0) + body.wifiTotal;
      const bleHits = (prev?.bleHits ?? 0) + body.bleHits;
      const bleBestRssi = maxOf(prev?.bleBestRssi, body.bleBestRssi);
      const bestDistM = minOf(prev?.bestDistM, body.bestDistM);
      const gpsCount = (prev?.gpsCount ?? 0) + body.gpsCount;
      const sampleCount = (prev?.sampleCount ?? 0) + body.sampleCount;
      const from = prev?.firstSeenAt && prev.firstSeenAt < firstSeenAt ? prev.firstSeenAt : firstSeenAt;
      const to = prev?.lastSeenAt && prev.lastSeenAt > lastSeenAt ? prev.lastSeenAt : lastSeenAt;

      // 用累加后的总量重算（单次的命中率不能代表整个窗口）
      const mergedRatio = computeConfidence(
        {
          ...body,
          wifiHits,
          wifiTotal,
          bleHits,
          bleBestRssi,
          bestDistM,
          gpsCount,
          sampleCount,
        } as PresenceReport,
        cfg,
        fence,
      );

      await this.prisma.checkinPresence.update({
        where: { id: existing.id },
        data: {
          firstSeenAt: from,
          lastSeenAt: to,
          sampleCount,
          wifiHits,
          wifiTotal,
          wifiMatched: merged as unknown as Prisma.InputJsonValue,
          bleHits,
          bleBestRssi,
          bestDistM,
          gpsCount,
          confidence: mergedRatio.confidence,
          signals: mergedRatio.signals as unknown as Prisma.InputJsonValue,
          deviceId: body.deviceId ?? null,
        },
      });

      return {
        ok: true,
        confidence: mergedRatio.confidence,
        suggestCheckin: mergedRatio.confidence >= cfg.suggestThreshold,
        hint: mergedRatio.hint,
      };
    }

    await this.prisma.checkinPresence.create({
      data: {
        activityId,
        personSno: ctx.user.sno,
        windowKind: body.windowKind,
        firstSeenAt,
        lastSeenAt,
        sampleCount: body.sampleCount,
        wifiHits: body.wifiHits,
        wifiTotal: body.wifiTotal,
        wifiMatched: (body.wifiMatched ?? []) as unknown as Prisma.InputJsonValue,
        bleHits: body.bleHits,
        bleBestRssi: body.bleBestRssi ?? null,
        bestDistM: body.bestDistM ?? null,
        gpsCount: body.gpsCount,
        confidence: computed.confidence,
        signals: computed.signals as unknown as Prisma.InputJsonValue,
        deviceId: body.deviceId ?? null,
      },
    });

    return {
      ok: true,
      confidence: computed.confidence,
      suggestCheckin: computed.confidence >= cfg.suggestThreshold,
      hint: computed.hint,
    };
  }

  /* ------------------------------------------------------------------ 查询 */

  /** `GET /checkin/presence/status?activityId=&windowKind=` —— 签到页右上角提示 */
  async status(
    ctx: AuthContext,
    activityIdRaw: string,
    windowKind: 'in' | 'out',
  ): Promise<PresenceStatus> {
    const activityId = parseActivityId(activityIdRaw);
    /**
     * 提示阈值来自活动自己的 presence 配置；这里原来写死 `PRESENCE_DEFAULTS.suggestThreshold`，
     * 与 `report()` 返回的 suggestCheckin 可能不一致（同一份置信度，上报说可签到、刷新又不建议）。
     */
    const activity = await this.prisma.activity.findUnique({
      where: { id: activityId },
      select: { policy: true, classCode: true },
    });
    if (!activity) {
      throw new NotFoundException({ code: 'activity_not_found', message: '活动不存在' });
    }
    if (!ctx.platform && !ctx.workspaces.some((w) => w.code === activity.classCode)) {
      throw new BadRequestException({ code: 'forbidden_class', message: '你不在该活动所属班级' });
    }
    const activityPolicy = (activity.policy ?? {}) as Record<string, unknown>;
    const parsedCfg = presenceConfigSchema.safeParse(activityPolicy.presence ?? {});
    const cfg = parsedCfg.success ? parsedCfg.data : PRESENCE_DEFAULTS;
    const row = await this.prisma.checkinPresence.findUnique({
      where: {
        activityId_personSno_windowKind: {
          activityId,
          personSno: ctx.user.sno,
          windowKind,
        },
      },
    });

    if (!row) {
      return {
        activityId: activityIdRaw,
        windowKind,
        confidence: 0,
        suggestCheckin: false,
        hint: '还没有采集到到场证据',
        signals: {},
        lastSeenAt: null,
        sampleCount: 0,
      };
    }

    const signals = (row.signals ?? {}) as PresenceStatus['signals'];
    return {
      activityId: activityIdRaw,
      windowKind,
      confidence: row.confidence,
      suggestCheckin: row.confidence >= cfg.suggestThreshold,
      hint: hintOf(signals, row.confidence),
      signals,
      lastSeenAt: row.lastSeenAt.toISOString(),
      sampleCount: row.sampleCount,
    };
  }

  /** 班委视角：某活动所有在场证据（用于"谁到了"与复核） */
  /**
   * 班委看全班的到场证据。
   *
   * ## 为什么必须自己再核一次班级（2026-12-09 安全审查 H1）
   *
   * 原来这条只有 `@RequireRole('class_officer')`，**没有任何班级校验**。
   * 而守卫只能回答"这个人在某个班是班委"——本路由的 query 里只有
   * `activityId`，没有 `classCode`，守卫取不到目标班，
   * 于是退化成"任意工作区角色够就行"。
   *
   * 结果：B 班班委可以遍历 `activityId=1..1000`，把 A 班
   * **谁到过教室、什么时候到、待了多久、离围栏多远**整表导出（带学号）。
   *
   * 现在按活动反查 `classCode`，要求调用者是那个班的人且至少班委。
   * 这条模式值得全域警惕：**凡是路径里没有 classCode 的 `@RequireRole`
   * 端点，service 里都必须自己核一次归属。**
   */
  async roster(activityIdRaw: string, ctx: AuthContext) {
    const activityId = parseActivityId(activityIdRaw);

    const activity = await this.prisma.activity.findUnique({
      where: { id: activityId },
      select: { classCode: true },
    });
    if (!activity) {
      throw new NotFoundException({ code: 'activity_not_found', message: '活动不存在' });
    }
    if (!ctx.platform) {
      const mine = ctx.workspaces.find((w) => w.code === activity.classCode);
      if (!mine) {
        throw new BadRequestException({ code: 'forbidden_class', message: '你不在该活动所属班级' });
      }
      if (roleRank(mine.role) < roleRank('class_officer')) {
        throw new ForbiddenException({ code: 'insufficient_role', message: '需要班委权限' });
      }
    }

    const rows = await this.prisma.checkinPresence.findMany({
      where: { activityId },
      orderBy: [{ windowKind: 'asc' }, { confidence: 'desc' }],
      take: 200,
    });
    return {
      items: rows.map((r) => ({
        personSno: r.personSno,
        windowKind: r.windowKind,
        confidence: r.confidence,
        wifiHits: r.wifiHits,
        bleHits: r.bleHits,
        bestDistM: r.bestDistM,
        firstSeenAt: r.firstSeenAt.toISOString(),
        lastSeenAt: r.lastSeenAt.toISOString(),
        signalHint: hintOf((r.signals ?? {}) as PresenceStatus['signals'], r.confidence),
      })),
    };
  }
}

/* ========================================================================== */
/* 纯函数：置信度算法                                                          */
/* ========================================================================== */

type Fence = { lat: number; lng: number; radiusM: number } | null;

function buildWindow(
  a: { id: bigint; title: string },
  windowKind: 'in' | 'out',
  from: Date,
  until: Date,
  cfg: { wifiBssids?: string[]; bleMacs?: string[]; sampleIntervalSec?: number },
  fence: Fence,
): PresenceWindow {
  return {
    activityId: String(a.id),
    title: a.title,
    windowKind,
    collectFrom: from.toISOString(),
    collectUntil: until.toISOString(),
    wifiBssids: (cfg.wifiBssids ?? []).map(normalizeMac),
    bleMacs: (cfg.bleMacs ?? []).map(normalizeMac),
    fence,
    sampleIntervalSec: cfg.sampleIntervalSec ?? PRESENCE_DEFAULTS.sampleIntervalSec ?? 30,
    envSalt: envSaltOf(a.id),
  };
}

/**
 * 环境指纹的哈希盐（按活动派生）。
 *
 * ## 为什么用"按活动派生"而不是一个全局盐
 *
 * 全局盐会让同一个人在不同活动里的哈希可比 —— 拼起来就是行动轨迹。
 * 按活动派生后：
 *   · 同一场活动内可比 → 够算"同场共识"
 *   · 跨活动不可比     → 拼不出轨迹
 *
 * 盐不保密也没关系：BSSID 是 48 位，但攻击者即使枚举出来，也只能得到
 * "某个活动里有哪些 AP"，拿不到跨时间的关联。真正防的是**关联**而非**反推**。
 */
function envSaltOf(activityId: bigint | string): string {
  return createHash('sha256')
    .update(`classplus.env.v1|${String(activityId)}`)
    .digest('hex')
    .slice(0, 32);
}

/** BSSID 一律小写冒号格式，避免 `AA:BB` 与 `aa:bb` 对不上 */
function normalizeMac(raw: string): string {
  return raw.trim().toLowerCase().replace(/-/g, ':');
}

function parseFence(raw: unknown): Fence {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const lat = Number(o.lat);
  const lng = Number(o.lng);
  const radiusM = Number(o.radiusM ?? o.radius);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(radiusM)) return null;
  return { lat, lng, radiusM };
}

function maxOf(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a == null) return b ?? null;
  if (b == null) return a;
  // RSSI 是负数，越大越近
  return Math.max(a, b);
}

function minOf(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a == null) return b ?? null;
  if (b == null) return a;
  return Math.min(a, b);
}

/**
 * 置信度（0–100）。
 *
 * ## 权重怎么定的
 *
 * 三路信号的**可信度差异是数量级的**，所以权重不能平均分：
 *
 * | 信号 | 含义 | 权重 |
 * |---|---|---|
 * | BLE 信标命中 | 教室里有台设备在广播，几米内才收得到 | 命中且 RSSI≥-85 → +45；更远 → +20 |
 * | WiFi 指纹命中 | 教室里那台路由器，同一层楼才扫得到 | ≥3 次 → +40；1–2 次 → +25 |
 * | GPS 在围栏内 | 只能说明"在学校附近"，楼里误差几十米 | ≤ 半个半径 → +25；≤ 半径 → +15 |
 *
 * ## 负证据比正证据更重要
 *
 * 如果 GPS 明确在围栏 2 倍半径之外（比如在校外），**无论 WiFi/BLE 怎么说**
 * 都封顶 25 分。理由：WiFi 指纹可能来自相邻教室（同一个 AP 覆盖），
 * 但"人在校门外"是硬事实。这一条挡住的是最常见的代签：
 * 同学在家，让教室里的朋友帮他连 WiFi 拍照。
 *
 * 反过来，没有 GPS 也不能加分也不能减分 —— 室内经常定不上，
 * 拿"没定位"当负面证据会误伤所有在一楼上课的人。
 */
export function computeConfidence(
  r: Pick<
    PresenceReport,
    'wifiHits' | 'wifiTotal' | 'bleHits' | 'bleBestRssi' | 'bestDistM' | 'gpsCount' | 'sampleCount'
  >,
  cfg: { wifiBssids?: string[]; bleMacs?: string[] },
  fence: Fence,
): { confidence: number; signals: PresenceStatus['signals']; hint: string } {
  const signals: PresenceStatus['signals'] = {};
  let score = 0;

  /* ---- BLE：最强的信号 ---- */
  const bleConfigured = (cfg.bleMacs ?? []).length > 0;
  if (bleConfigured && r.bleHits > 0) {
    const rssi = r.bleBestRssi ?? -127;
    const strong = rssi >= -85;
    score += strong ? 45 : 20;
    signals.ble = { hits: r.bleHits, bestRssi: r.bleBestRssi ?? null };
  }

  /* ---- WiFi 指纹 ---- */
  const wifiConfigured = (cfg.wifiBssids ?? []).length > 0;
  if (wifiConfigured && r.wifiHits > 0) {
    score += r.wifiHits >= 3 ? 40 : 25;
    const ratio = r.wifiTotal > 0 ? r.wifiHits / r.wifiTotal : 0;
    signals.wifi = { hits: r.wifiHits, total: r.wifiTotal, ratio: Math.round(ratio * 1000) / 1000 };
  }

  /* ---- GPS ---- */
  if (fence && r.bestDistM != null) {
    signals.gps = { bestDistM: r.bestDistM, samples: r.gpsCount };
    if (r.bestDistM <= fence.radiusM * 0.5) score += 25;
    else if (r.bestDistM <= fence.radiusM) score += 15;
  }

  /* ---- 负证据封顶 ---- */
  if (fence && r.bestDistM != null && r.bestDistM > fence.radiusM * 2) {
    score = Math.min(score, 25);
  }

  // 一路信号都没配（活动没填 WiFi/BLE 又没围栏）→ 无法判定，给 0 而不是猜
  if (!bleConfigured && !wifiConfigured && !fence) score = 0;

  const confidence = Math.max(0, Math.min(100, Math.round(score)));
  return { confidence, signals, hint: hintOf(signals, confidence) };
}

function hintOf(signals: PresenceStatus['signals'], confidence: number): string {
  if (confidence >= 85) return '已确认你在教室，可以放心签到';
  if (confidence >= 70) return '检测到你在教室附近，建议签到';
  if (confidence >= 40) return '检测到你可能在教室，需要你确认';
  const parts: string[] = [];
  if (signals.wifi) parts.push(`WiFi 匹配 ${signals.wifi.hits} 次`);
  if (signals.ble) parts.push(`信标 ${signals.ble.hits} 次`);
  if (signals.gps?.bestDistM != null) parts.push(`距教室 ${signals.gps.bestDistM} 米`);
  if (parts.length === 0) return '未采集到可用于判断的信号';
  return `信号偏弱（${parts.join('、')}），请按正常流程扫码/定位签到`;
}
