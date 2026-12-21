import { Injectable, Logger, Optional } from '@nestjs/common';
import { DistributedLockService } from '../../common/distributed-lock';
import { Cron } from '@nestjs/schedule';
import { AppService } from './app.service';

/**
 * App 日志保留期清理。
 *
 * 为什么单独一个 provider 而不是塞进 `AppService`：
 * `@Cron` 的方法要求 provider 在容器里，塞进 service 也能跑，但那样
 * 每次读 service 都会带着"它还会定时清库"这个隐含职责。
 * 分开之后 `AppService` 是纯函数式的（给参数、返结果），好测。
 *
 * 为什么是 14 天：
 *   · 一个班 31 人，崩溃/白屏这类事件每月量级是几十条，14 天足够定位
 *   · `platform_app_log` 的行不大但会涨，14 天 × 每天几条 = 长期几十行，
 *     对 40GB 的机器毫无压力
 *
 * 时间选 04:30 —— 归档任务在 03:00，错开半小时，避免两个 cron 抢 IO。
 */
@Injectable()
export class AppLogRetention {
  private readonly log = new Logger(AppLogRetention.name);

  constructor(
    private readonly app: AppService,
    @Optional() private readonly locks?: DistributedLockService,
  ) {}

  @Cron('30 4 * * *', { timeZone: 'Asia/Shanghai' })
  async prune(): Promise<void> {
    const run = async () => {
      try {
        const removed = await this.app.pruneLogs(14);
        if (removed > 0) this.log.log(`清理 ${removed} 条过期 App 日志`);
      } catch (err) {
        // 清理失败不该影响任何业务，只记日志
        this.log.warn(`清理 App 日志失败：${(err as Error).message}`);
      }
    };
    if (this.locks) {
      await this.locks.runExclusive('cron:app-log-prune', 300_000, run);
    } else {
      await run();
    }
  }
}