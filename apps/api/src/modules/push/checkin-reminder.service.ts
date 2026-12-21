import { Injectable, Logger, Optional } from '@nestjs/common';
import { DistributedLockService } from '../../common/distributed-lock';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { normalizeCheckinPolicy } from '../activity/activity.policy';
import { PushService } from './push.service';

/**
 * 签到 / 签退的**到点提醒**（服务端定时推送）。
 *
 * ## 为什么必须在服务端做
 *
 * Android 壳有本地精确闹钟（`CheckinAlarm`）自己叫醒；iOS PWA 没有 ——
 * 页面一关 JS 就停，Service Worker 也不能按时间唤醒，**只能等服务端推**。
 * 所以「到点提醒」对 iOS 的唯一实现就是：每分钟看一次，窗口开了就推。
 *
 * ## 什么时候推（与 checkin.phase.ts 同一套边界）
 *
 *   · 签到：`startAt − windowMin`（窗口开放那一刻）
 *   · 签退：`endAt − windowMin`（**仅** `policy.allowCheckout = true` 的活动）
 *
 * 没有签退的活动不推签退（"如果有签退的话推，没有就不用了"）。
 *
 * ## 推给谁
 *
 *   · 签到：全班在册成员 − 已批假 − 已有签到记录（approved/pending）
 *   · 签退：已签到（approved）且还没有签退记录的人 − 已批假
 *
 * 只有订阅了 Web Push 的设备会真正收到（`PushService.notifyMany` 里按设备挑），
 * Android 同学没订阅 Web Push，仍走自己的本地闹钟，不会重复。
 *
 * ## 只推一次
 *
 * 用 `activity.checkinRemindedAt / checkoutRemindedAt` 做 DB 标记：
 * 先原子 claim（updateMany where 标记为 null），成功才推 ——
 * 服务重启、部署都不会重发。宽限 3 分钟：某次 tick 被拖慢/跳过时还能补上。
 */

export type ReminderKind = 'checkin' | 'checkout';

export interface ReminderCandidate {
  startAt: Date;
  endAt: Date;
  policy: unknown;
  checkinRemindedAt: Date | null;
  checkoutRemindedAt: Date | null;
}

/** 宽限窗口：到点后多久内还算"该推"（超过就不补了，避免一启动给旧活动乱推） */
export const CATCHUP_MS = 3 * 60_000;

/**
 * 纯函数：这一刻该推哪几种提醒。
 * 抽出来是为了能单测边界（开放前 1 秒 / 开放那一刻 / 超过宽限 / 已推过 / 没开签退）。
 */
export function dueReminders(a: ReminderCandidate, nowMs: number): ReminderKind[] {
  const p = normalizeCheckinPolicy(a.policy);
  const w = p.windowMin * 60_000;
  const out: ReminderKind[] = [];

  const openFrom = a.startAt.getTime() - w;
  if (!a.checkinRemindedAt && nowMs >= openFrom && nowMs <= openFrom + CATCHUP_MS) {
    out.push('checkin');
  }

  if (p.allowCheckout) {
    const checkoutFrom = a.endAt.getTime() - w;
    if (!a.checkoutRemindedAt && nowMs >= checkoutFrom && nowMs <= checkoutFrom + CATCHUP_MS) {
      out.push('checkout');
    }
  }
  return out;
}

@Injectable()
export class CheckinReminderService {
  private readonly log = new Logger(CheckinReminderService.name);
  /** 防重入：上一轮还在推（网络慢）时下一分钟又进来 */
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
    @Optional() private readonly locks?: DistributedLockService,
  ) {}

  @Cron('* * * * *', { timeZone: 'Asia/Shanghai', name: 'checkin-reminder' })
  async sweep(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const run = async () => {
      try {
        await this.tick(new Date());
      } catch (err) {
        this.log.warn(`签到/签退提醒扫描失败: ${(err as Error).message}`);
      }
    };
    try {
      if (this.locks) {
        await this.locks.runExclusive('cron:checkin-reminder', 50_000, run);
      } else {
        await run();
      }
    } finally {
      this.running = false;
    }
  }

  async tick(now: Date): Promise<void> {
    const nowMs = now.getTime();
    const rows = await this.prisma.activity.findMany({
      where: { checkinEnabled: true, status: { in: ['draft', 'open'] } },
      select: {
        id: true,
        title: true,
        classCode: true,
        startAt: true,
        endAt: true,
        policy: true,
        checkinRemindedAt: true,
        checkoutRemindedAt: true,
      },
    });

    for (const a of rows) {
      for (const kind of dueReminders(a, nowMs)) {
        try {
          await this.sendOne(a, kind, now);
        } catch (err) {
          this.log.warn(`活动 ${a.id} ${kind} 提醒失败: ${(err as Error).message}`);
        }
      }
    }
  }

  private async sendOne(
    a: {
      id: bigint;
      title: string;
      classCode: string;
      startAt: Date;
      endAt: Date;
    },
    kind: ReminderKind,
    now: Date,
  ): Promise<void> {
    /*
      先原子 claim：`where 标记为 null` 的 updateMany 只有一个能成功。
      并发（多实例 / 重入）时另一个 count=0 直接退出，不会双推。
    */
    const claim =
      kind === 'checkin'
        ? await this.prisma.activity.updateMany({
            where: { id: a.id, checkinRemindedAt: null },
            data: { checkinRemindedAt: now },
          })
        : await this.prisma.activity.updateMany({
            where: { id: a.id, checkoutRemindedAt: null },
            data: { checkoutRemindedAt: now },
          });
    if (claim.count !== 1) return;

    const snos = await this.recipients(a, kind);
    if (snos.length === 0) {
      this.log.debug(`活动 ${a.id} ${kind} 无人需要提醒`);
      return;
    }

    await this.push.notifyMany(snos, {
      title: a.title,
      body: kind === 'checkin' ? '签到开始了，记得签到' : '别忘了签退',
      path: `/checkin/${a.id}`,
      kind,
    });
    this.log.log(`活动 ${a.id} ${kind} 提醒已发 → ${snos.length} 人`);
  }

  private async recipients(
    a: { id: bigint; classCode: string; startAt: Date; endAt: Date },
    kind: ReminderKind,
  ): Promise<string[]> {
    const unit = await this.prisma.orgUnit.findUnique({
      where: { code: a.classCode },
      select: { id: true },
    });
    if (!unit) return [];

    const members = await this.prisma.membership.findMany({
      where: { orgUnitId: unit.id, status: 'active', person: { status: 'active' } },
      select: { person: { select: { sno: true } } },
    });
    const all = members.map((m) => m.person.sno);

    /* 已批假（新数据按活动精确匹配；历史数据按时间重叠） */
    const leaves = await this.prisma.leaveRequest.findMany({
      where: {
        classCode: a.classCode,
        status: 'approved',
        OR: [
          { activityId: a.id },
          { activityId: null, startAt: { lte: a.endAt }, endAt: { gte: a.startAt } },
        ],
      },
      select: { personSno: true },
    });
    const onLeave = new Set(leaves.map((l) => l.personSno));

    const ins = await this.prisma.checkinRecord.findMany({
      where: { activityId: a.id, direction: 'in', reviewStatus: { in: ['approved', 'pending'] } },
      select: { personSno: true, reviewStatus: true },
    });
    const checkedIn = new Set(ins.map((r) => r.personSno));

    if (kind === 'checkin') {
      return all.filter((sno) => !onLeave.has(sno) && !checkedIn.has(sno));
    }

    /* 签退提醒：只提醒"真的到场了、还没签退"的人 —— 没签到的人不该被催签退 */
    const outs = await this.prisma.checkinRecord.findMany({
      where: { activityId: a.id, direction: 'out' },
      select: { personSno: true },
    });
    const signedOut = new Set(outs.map((r) => r.personSno));
    const attended = new Set(ins.filter((r) => r.reviewStatus === 'approved').map((r) => r.personSno));
    return all.filter((sno) => attended.has(sno) && !signedOut.has(sno) && !onLeave.has(sno));
  }
}
