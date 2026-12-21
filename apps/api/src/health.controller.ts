import { Controller, Get } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service';
import { Public } from './common/auth.decorators';

const started = Date.now();

/**
 * 服务版本。设置页「关于」、概览页「服务状态」都读它的返回值。
 *
 * ## 必须与另外三处一致
 *
 *   · `android/app/build.gradle` 的 `appVersionName`（APK 的 versionName）
 *   · 根 `package.json` / `apps/api` / `apps/web` 的 `version`
 *
 * 2026-12-10 踩过一次：APK 已经发到 1.1.9，这里还停在 1.1.0 ——
 * 于是「设置 → 关于」显示 1.1.0，而用户手机上装的是 1.1.9，
 * 看到的人只会得出「版本号是错的」这一个结论。
 *
 * 防复发：`scripts/check-version-sync.py` 静态比对四处，
 * 发布前跑一次（和 check-remoteviews / check-kotlin-comments 同一批）。
 */
export const SERVICE_VERSION = '1.3.10';

@Controller()
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get('health')
  async health() {
    let db = 'ok';
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      db = 'down';
    }
    return {
      ok: db === 'ok',
      service: 'classplus-api',
      version: SERVICE_VERSION,
      db,
      uptimeSec: Math.round((Date.now() - started) / 1000),
      time: new Date().toISOString(),
    };
  }
}
