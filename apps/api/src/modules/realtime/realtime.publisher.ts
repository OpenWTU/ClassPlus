import { Injectable, Logger, Optional } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { BufferedRealtimeEvent, CheckinCountPayload, RealtimeEventKind } from '@classplus/shared';
import { RedisService } from '../../common/redis.service';
import { RealtimeBuffer } from './realtime.buffer';

/**
 * 事件发布端 —— 业务代码只调这里，**永远不碰 WebSocket**。
 *
 * ## 与旧版的三处差别
 *
 * 1. **一个通用 `publish(kind, classCode, payload)`**，而不是每个业务一个方法。
 *    原来只有 `noticePublished`，加一个事件就得加一个方法、灌一条 sink。
 * 2. **序号与缓冲在服务端统一分配**（`RealtimeBuffer`），业务侧不关心 seq。
 * 3. **`checkin.count` 自带 5 秒合并**：签到高峰三十人同时进来，
 *    逐条推会把连接变成刷屏，客户端也渲染不过来。
 */
@Injectable()
export class RealtimePublisher {
  private readonly log = new Logger(RealtimePublisher.name);

  /**
   * 由网关在 `afterInit` 注入广播函数。
   *
   * 用回调而不是直接依赖网关：网关要注入 publisher 才能广播，
   * 两者直接互相依赖会形成循环。
   */
  private sink: ((event: BufferedRealtimeEvent) => number) | null = null;

  /** 待合并的到场计数：classCode → 最新一份（后到覆盖先到） */
  private readonly pendingCounts = new Map<string, CheckinCountPayload>();
  private flushTimer: NodeJS.Timeout | null = null;

  /** 计数合并窗口 */
  private readonly mergeMs = 5_000;
  private readonly nodeId = randomBytes(6).toString('hex');
  private redisSubscribed = false;

  constructor(
    private readonly buffer: RealtimeBuffer,
    @Optional() private readonly redis?: RedisService,
  ) {}

  attach(sink: (event: BufferedRealtimeEvent) => number): void {
    this.sink = sink;
    if (this.redis?.enabled && !this.redisSubscribed) {
      this.redisSubscribed = true;
      void this.redis.subscribe('cp:realtime:events', (raw) => {
        try {
          const msg = JSON.parse(raw) as {
            originNodeId?: string;
            classCode: string;
            kind: RealtimeEventKind;
            payload: Record<string, unknown>;
          };
          if (msg.originNodeId === this.nodeId) return;
          this.dispatchLocal(msg.classCode, msg.kind, msg.payload);
        } catch (err) {
          this.log.warn(`解析跨节点实时事件失败: ${(err as Error).message}`);
        }
      });
    }
  }

  private dispatchLocal(classCode: string, kind: RealtimeEventKind, payload: Record<string, unknown>): number {
    if (!this.sink) return 0;
    const event = this.buffer.push(classCode, kind, payload);
    const sent = this.sink(event);
    if (sent > 0) this.log.debug(`${kind} seq=${event.seq} → ${classCode} 推给 ${sent} 个连接`);
    return sent;
  }

  /** 当前序号：客户端重连时用它对齐 */
  seq(classCode: string): number {
    return this.buffer.currentSeq(classCode);
  }

  /** 重连补发用：取 `after` 之后仍在窗口内的事件 */
  since(classCode: string, after: number): BufferedRealtimeEvent[] {
    return this.buffer.since(classCode, after);
  }

  /**
   * 发一条事件。
   *
   * 返回送达连接数；没有连接时返回 0 且**不报错** ——
   * 没人听是常态（大家都在同一时刻退出也是常态），不是异常。
   */
  publish(classCode: string, kind: RealtimeEventKind, payload: Record<string, unknown>): number {
    if (this.redis?.enabled) {
      void this.redis.publish(
        'cp:realtime:events',
        JSON.stringify({ originNodeId: this.nodeId, classCode, kind, payload }),
      );
    }
    if (!this.sink) return 0;
    try {
      return this.dispatchLocal(classCode, kind, payload);
    } catch (e) {
      // 实时推送失败绝不能影响"业务已经写进库"这个事实
      this.log.warn(`实时推送失败（${kind}）：${(e as Error).message}`);
      return 0;
    }
  }

  /**
   * 通知发布。
   *
   * 推的内容**故意很小**：只带 id/标题/分类。客户端收到后仍去
   * `GET /notices/pending` 拉权威数据再弹通知 —— 这样"弹什么、游标怎么走"
   * 只有一处逻辑，不会出现推送与列表不一致。
   */
  noticePublished(classCode: string, notice: { id: bigint; title: string; category: string }): void {
    this.publish(classCode, 'notice.published', {
      id: String(notice.id),
      title: notice.title,
      category: notice.category,
    });
  }

  /**
   * 到场人数变化 —— **合并上报**。
   *
   * 不立即发，而是记下最新一份，5 秒后统一发出去。
   * 一次签到的三十条到达记录，最终只会变成 3–4 条 `checkin.count`。
   */
  checkinCount(classCode: string, payload: CheckinCountPayload): void {
    this.pendingCounts.set(classCode, payload);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushCounts();
    }, this.mergeMs);
    /* 不让这个定时器拖住进程退出（部署重启时不该等 5 秒） */
    this.flushTimer.unref?.();
  }

  private flushCounts(): void {
    const entries = [...this.pendingCounts.entries()];
    this.pendingCounts.clear();
    for (const [classCode, payload] of entries) {
      this.publish(classCode, 'checkin.count', { ...payload });
    }
  }
}
