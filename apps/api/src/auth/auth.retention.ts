import { Injectable, Logger, Optional } from '@nestjs/common';
import { DistributedLockService } from '../common/distributed-lock';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';

/**
 * 会话表清理。
 *
 * ## 为什么需要（2026-12-08 实测发现）
 *
 * 验证「退出所有设备」时看到这个账号有 **50 条有效会话、总量上百条** ——
 * 全是历史登录与轮换留下的。`platform_session` 只有在
 *   · 主动轮换（`rotate`）
 *   · 登出
 *   · 改密码 / 退出所有设备
 * 这三种情况下才写 `revokedAt`，**过期行永远不会删**。
 *
 * 后果有两层：
 *   1. 「登录设备」列表被几十条 `curl/8.18.0` 撑满，用户找不到自己那台手机
 *   2. 表无限增长（每个 refresh 轮换都插一行，30 天有效期内一台设备就有几十行）
 *
 * ## 保留策略
 *
 *   · 已吊销 / 已过期 且 **超过 7 天** → 删
 *   · 未吊销且未过期 → 一律保留（那是真实活跃会话）
 *
 * 为什么留 7 天而不是立刻删：刚吊销的行短期内还有排障价值
 * （"用户说被踢了，是不是我这边干的？"），一周后就没意义了。
 */
@Injectable()
export class SessionRetention {
  private readonly log = new Logger(SessionRetention.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly locks?: DistributedLockService,
  ) {}

  @Cron('40 4 * * *', { timeZone: 'Asia/Shanghai' })
  async prune(): Promise<void> {
    const run = async () => {
    try {
      const cutoff = new Date(Date.now() - 7 * 86_400_000);
      const { count } = await this.prisma.session.deleteMany({
        where: {
          OR: [{ revokedAt: { lt: cutoff } }, { expiresAt: { lt: cutoff } }],
        },
      });
      if (count > 0) this.log.log(`清理 ${count} 条过期/已吊销会话`);
    } catch (err) {
      // 清理失败不该影响任何业务
      this.log.warn(`清理会话失败：${(err as Error).message}`);
    }
    };
    if (this.locks) {
      await this.locks.runExclusive('cron:auth-session-prune', 300_000, run);
    } else {
      await run();
    }
  }

  /**
   * 供手动调用（排障用）：返回当前会话表的规模分布。
   * 不出现在任何 HTTP 接口上 —— 它不是业务功能，
   * 只是我在运维时能一条命令看清"表是不是在失控"。
   */
  async stats(): Promise<{ active: number; revoked: number; expired: number }> {
    const now = new Date();
    const [active, revoked, expired] = await this.prisma.$transaction([
      this.prisma.session.count({ where: { revokedAt: null, expiresAt: { gt: now } } }),
      this.prisma.session.count({ where: { revokedAt: { not: null } } }),
      this.prisma.session.count({ where: { revokedAt: null, expiresAt: { lte: now } } }),
    ]);
    return { active, revoked, expired };
  }
}