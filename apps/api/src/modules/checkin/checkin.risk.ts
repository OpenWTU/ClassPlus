import { Injectable } from '@nestjs/common';
import { Prisma } from '@classplus/db';
import { RISK_KIND_LABELS as LABELS } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { normalizeCheckinPolicy } from '../activity/activity.policy';
import { distanceMeters, evaluateFence, type FenceSpec } from './checkin.geo';

/**
 * 签到风控：只记录、不阻断（契约 §3「同 deviceHash ≥2 人 → 写 RiskEvent，不阻断」）。
 * 所有写入都是 best-effort：风控失败绝不能让一次现场签到变成 500。
 *
 * 围栏例外：围栏是**硬拒**（403 fence_outside），判定发生在 service 写库前，
 * 这里的 `recordFenceOutside` 只负责把「班委代签带了圈外坐标」这类漏网情况记成风险事件。
 */

const asJson = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;

/**
 * 风险类型的中文标签（契约 A7：kind → 中文在后端给，前端不许自己再维护一份）。
 *
 * 表里同时收 schema 注释里的旧名（`too_fast`）和现用名（`impossible_speed`），
 * 历史数据不做迁移也能正常显示；未知 kind 原样回显，不吞掉线索。
 */
export { RISK_KIND_LABELS, riskKindLabel } from '@classplus/shared';

/** kind → 中文标签，未知 kind 回退原值 */

/** 判定「不可能速度」的速度阈值：30 m/s ≈ 108 km/h，步行/骑行/驾车市区都到不了 */
export const IMPOSSIBLE_SPEED_MPS = 30;

/** 两个围栏中心距离小于这个值时不算「跨地点」，避免同楼不同教室误判 */
export const IMPOSSIBLE_SPEED_MIN_M = 200;

/** 兼容旧引用：几何公式的唯一实现已移到 `checkin.geo.ts` */
export { distanceMeters } from './checkin.geo';

@Injectable()
export class CheckinRiskService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 设备指纹：先登记 (personSno, deviceHash)，再看这台设备被几个人用过。
   * ≥2 人 → 写一条 `shared_device`，返回风险标签给前端提示班委复核。
   */
  async recordDevice(
    activityId: bigint | null,
    personSno: string,
    deviceHash: string | undefined,
    userAgent: string | undefined,
  ): Promise<string[]> {
    const hash = deviceHash?.trim();
    if (!hash) return [];

    const ua = userAgent ? userAgent.slice(0, 255) : null;
    try {
      await this.prisma.deviceFingerprint.upsert({
        where: { personSno_deviceHash: { personSno, deviceHash: hash } },
        create: { personSno, deviceHash: hash, ua },
        update: { lastSeen: new Date(), ua },
      });
    } catch {
      // 并发 upsert 撞唯一键：忽略，后面的统计不依赖这一行
    }

    try {
      const rows = await this.prisma.deviceFingerprint.findMany({
        where: { deviceHash: hash },
        select: { personSno: true },
      });
      const persons = [...new Set(rows.map((row) => row.personSno))];
      if (persons.length < 2) return [];

      await this.prisma.riskEvent.create({
        data: {
          activityId,
          personSno,
          kind: 'shared_device',
          level: 'warn',
          detail: asJson({ deviceHash: hash, persons, count: persons.length }),
        },
      });
      return ['shared_device'];
    } catch {
      return [];
    }
  }

  /**
   * 圈外记录（只记不拒）。
   * 自助签到已在写库前 403 硬拒，所以这里主要覆盖「班委代签时也带了坐标」的情况。
   */
  async recordFenceOutside(
    activityId: bigint | null,
    personSno: string,
    fence: FenceSpec | undefined,
    position: { lat?: number | null; lng?: number | null },
    accuracy?: number | null,
  ): Promise<string[]> {
    /* 判据与硬拒那边同源：带精度容差，否则会出现「放行了但被判圈外」的自相矛盾 */
    const verdict = evaluateFence(fence, position, accuracy);
    if (!verdict.outside) return [];
    return this.writeRisk(activityId, personSno, 'out_of_fence', {
      distM: verdict.distM,
      radius: verdict.radius,
      lat: position.lat,
      lng: position.lng,
    });
  }

  /** 浏览器定位精度过差（>100m）：仍按上报坐标判围栏，只留痕（契约 §2） */
  async recordLowAccuracy(
    activityId: bigint | null,
    personSno: string,
    accuracy: number | undefined,
  ): Promise<string[]> {
    if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy <= 100) return [];
    return this.writeRisk(activityId, personSno, 'low_gps_accuracy', { accuracy });
  }

  /**
   * 不可能速度：与本人**上一条**（别的活动的）签到记录比时间/位移。
   *
   * 位移用两次活动的围栏圆心距离近似——CheckinRecord 没有经纬度列，
   * 圆心是这条记录唯一可复原的位置锚点；两个活动都声明了围栏才判，
   * 没围栏时没有可比的位置，宁可不判也不造标记（避免误伤真实用户）。
   */
  async checkImpossibleSpeed(
    activityId: bigint,
    personSno: string,
    now: Date,
    fence: FenceSpec | undefined,
  ): Promise<string[]> {
    if (!fence) return [];
    try {
      const previous = await this.prisma.checkinRecord.findFirst({
        where: { personSno, direction: 'in', NOT: { activityId } },
        orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }],
        select: { checkedAt: true, activityId: true, activity: { select: { policy: true, title: true } } },
      });
      if (!previous) return [];

      const previousFence = normalizeCheckinPolicy(previous.activity?.policy).fence;
      if (!previousFence) return [];

      const dtSec = (now.getTime() - previous.checkedAt.getTime()) / 1000;
      if (dtSec <= 0) return [];

      const meters = distanceMeters(previousFence, fence);
      if (meters < IMPOSSIBLE_SPEED_MIN_M) return [];

      const speed = meters / dtSec;
      if (speed <= IMPOSSIBLE_SPEED_MPS) return [];

      return await this.writeRisk(activityId, personSno, 'impossible_speed', {
        prevActivityId: String(previous.activityId),
        prevActivityTitle: previous.activity?.title ?? null,
        prevCheckedAt: previous.checkedAt,
        meters: Math.round(meters),
        dtSec: Math.round(dtSec),
        speedMps: Math.round(speed * 10) / 10,
      });
    } catch {
      return [];
    }
  }

  /** 统一的风险事件落库：失败吞掉，返回命中的标签 */
  private async writeRisk(
    activityId: bigint | null,
    personSno: string,
    kind: string,
    detail: Record<string, unknown>,
  ): Promise<string[]> {
    try {
      await this.prisma.riskEvent.create({
        data: { activityId, personSno, kind, level: 'warn', detail: asJson(detail) },
      });
      return [kind];
    } catch {
      return [];
    }
  }
}
