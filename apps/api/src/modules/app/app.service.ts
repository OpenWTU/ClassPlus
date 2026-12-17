import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type {
  AppConfigResponse,
  AppLogBatch,
  AppReleaseResponse,
  LatestReleaseQuery,
} from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * App 支撑服务：遥控开关 / 版本清单 / 日志上报。
 *
 * ## 为什么这三件事放在一个模块
 *
 * 它们共同点是**都不属于任何业务域**：通知、签到、积分都不知道 App 的存在。
 * 而它们又都很小（每个方法几行），拆成三个模块只会制造三份样板。
 *
 * ## 为什么不读配置文件
 *
 * `03-platform.md` 里最初想的是「读 json 不重启」，实际做下来发现落库更省事：
 *   · 改一行数据就能改灰度百分比，不用脚本也不用部署
 *   · `platform_app_release` 天然有历史（发过哪些版本、哪个被撤销）
 *   · 撤销坏包只要 `UPDATE ... SET revoked_at = now()`
 */
@Injectable()
export class AppService {
  private readonly log = new Logger(AppService.name);

  constructor(private readonly prisma: PrismaService) {}

  /* ------------------------------------------------------------------ 开关 */

  /**
   * `GET /app/config` —— 遥控开关。
   *
   * 所有默认值都取**最保守**那一档：接口挂了、字段缺失、库查不到，
   * 客户端拿到的都应该是"不折腾、最不容易出事"的行为
   * （关实时通道、走轮询、不开更新）。
   */
  async config(): Promise<AppConfigResponse> {
    const now = new Date();
    // 最低支持版本从「当前最新的未撤销版本」里读，避免单独维护一份配置
    const latest = await this.prisma.appRelease.findFirst({
      where: { platform: 'android', revokedAt: null, publishedAt: { lte: now } },
      orderBy: { versionCode: 'desc' },
      select: { minSupportedVersionCode: true },
    });

    return {
      serverTime: now.toISOString(),
      /**
       * 实时通道总闸。**出事时不发版就能关** —— 这是整套 WS 方案里
       * 最重要的一行（见 docs/mobile/15-跨端方案汇报.md §3.6）。
       *
       * 默认开：协议 v1 已上线且新旧客户端都能用。
       * 服务器上 `WS_ENABLED=false` + 重启即可全端退回轮询。
       */
      wsEnabled: process.env.WS_ENABLED !== 'false',
      // 15 分钟是 WorkManager 的系统下限，调更小也做不到
      pollIntervalMin: 15,
      updateEnabled: true,
      minSupportedVersionCode: latest?.minSupportedVersionCode ?? 0,
      nativeDownloadEnabled: true,
    };
  }

  /* ------------------------------------------------------------------ 版本 */

  /**
   * `GET /app/release/latest` —— 版本检查。
   *
   * ## 灰度怎么分桶
   *
   * `crc32(deviceId) % 100 < rolloutPercent`。
   * 用 deviceId 而不是随机数：同一个设备每次查询结果一致，
   * 不会出现"第一次说能更新、重试又说没有"的抖动。
   */
  async latestRelease(
    query: LatestReleaseQuery,
    deviceId?: string,
  ): Promise<AppReleaseResponse> {
    const platform = query.platform ?? 'android';
    const current = query.versionCode ?? 0;
    const now = new Date();

    /**
     * 只取未撤销的版本。`revokedAt` 是发了坏包时的紧急刹车 ——
     * 置位后所有客户端都不再被引导更新到它，已装上的靠"最低支持版本"逼降级。
     */
    const latest = await this.prisma.appRelease.findFirst({
      where: { platform, revokedAt: null, publishedAt: { lte: now } },
      orderBy: { versionCode: 'desc' },
    });

    if (!latest) {
      return {
        available: false,
        latest: null,
        mustUpdate: false,
        message: null,
      };
    }

    const meta = {
      versionCode: latest.versionCode,
      versionName: latest.versionName,
      apkUrl: latest.apkUrl,
      sizeBytes: Number(latest.sizeBytes),
      sha256: latest.sha256,
      certSha256: latest.certSha256,
      changelog: latest.changelog,
      force: latest.force,
    };

    // 低于最低支持版本 = 必须更新（不管灰度，也不管是不是最新版）
    const belowMinimum = current < latest.minSupportedVersionCode;
    if (belowMinimum) {
      return {
        available: true,
        latest: meta,
        mustUpdate: true,
        message: `当前版本过低（${current}），需要更新到 ${latest.versionName} 才能继续使用`,
      };
    }

    // 不比我新 → 没有更新
    if (latest.versionCode <= current) {
      return { available: false, latest: meta, mustUpdate: false, message: null };
    }

    // 灰度：不在桶里的用户看不到这次更新（强制更新例外）
    const inRollout = latest.force || this.inRollout(deviceId, latest.rolloutPercent);
    if (!inRollout) {
      return { available: false, latest: meta, mustUpdate: false, message: null };
    }

    return {
      available: true,
      latest: meta,
      mustUpdate: latest.force,
      message: latest.force ? `${latest.versionName} 为必须更新的版本` : null,
    };
  }

  /** 稳定分桶：同一个 deviceId 永远落同一个桶 */
  private inRollout(deviceId: string | undefined, percent: number): boolean {
    if (percent >= 100) return true;
    if (percent <= 0) return false;
    // 没有 deviceId 时按"不在灰度内"处理 —— 宁可漏发，不要误伤
    if (!deviceId) return false;
    return crc32(deviceId) % 100 < percent;
  }

  /* ------------------------------------------------------------------ 日志 */

  /**
   * `POST /app/log` —— 崩溃 / JS 错误 / 白屏 / 桥坏 JSON 上报。
   *
   * 刻意做得极小：只落库，不做聚合、不报警、不实时推。
   * 保留期 14 天由 `@Cron` 清理（见 `app.retention.ts`）。
   */
  async writeLogs(batch: AppLogBatch, personSno: string | null): Promise<{ received: number }> {
    const entries = 'entries' in batch ? batch.entries : [batch];
    if (entries.length === 0) {
      throw new BadRequestException({ code: 'empty_batch', message: '没有可写入的日志' });
    }

    await this.prisma.appLog.createMany({
      data: entries.map((e) => ({
        kind: e.kind,
        personSno,
        deviceId: e.deviceId ?? null,
        appVersionCode: e.appVersionCode ?? 0,
        hostKind: e.hostKind ?? null,
        // 列宽 500，这里再兜一次（校验层已限 500，防有人绕过 schema 直连）
        message: e.message.slice(0, 500),
        detail: (e.detail ?? undefined) as never,
      })),
    });

    this.log.debug(`收到 ${entries.length} 条 App 日志`);
    return { received: entries.length };
  }

  /** 清理 N 天前的日志（供 cron 调用） */
  async pruneLogs(days = 14): Promise<number> {
    const before = new Date(Date.now() - days * 86_400_000);
    const { count } = await this.prisma.appLog.deleteMany({
      where: { createdAt: { lt: before } },
    });
    return count;
  }
}

/**
 * CRC32（IEEE）。
 *
 * 为什么不用 SHA-256 取模：分桶只需要"稳定 + 均匀"，CRC32 够用且
 * 快一个数量级。也用不着引入依赖 —— 十几行查表就够。
 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(input: string): number {
  let crc = 0xffffffff;
  for (let i = 0; i < input.length; i += 1) {
    crc = CRC_TABLE[(crc ^ input.charCodeAt(i)) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
