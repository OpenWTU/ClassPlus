import { Injectable } from '@nestjs/common';
import type { BufferedRealtimeEvent, RealtimeEventKind } from '@classplus/shared';

/**
 * 事件环形缓冲 + 序号分配（**单进程内存**，不落库）。
 *
 * ## 为什么可以不落库
 *
 * 它的唯一用途是"重连后补发最近漏掉的几条"。窗口是 **5 分钟 / 每班 200 条**：
 * 超过这个窗口的断线，客户端本来就应该重新拉一次全量（它也需要刷新页面状态）。
 * 为此建一张表、每秒钟写几十行，收益远小于成本。
 *
 * ## 序号为什么全局递增
 *
 * 协议里客户端只有**一个** `resumeFrom` 游标（Web/Android 都以收到过的最大 seq
 * 重连），且客户端会把 `seq <= 已见最大 seq` 的事件当作重复丢掉。
 * 如果序号按班独立，多班用户会拿 A 班的较大序号把 B 班的较小序号事件挡掉；
 * 重连时同一个 `resumeFrom` 也会把序号落后的班全部跳过。
 * 因此序号必须全局单调；事件存储仍按班分桶，`since(classCode, after)` 只取该班事件。
 */
@Injectable()
export class RealtimeBuffer {
  /** classCode → 最近的事件（按 seq 升序） */
  private readonly buffers = new Map<string, BufferedRealtimeEvent[]>();
  /**
   * 全局单调序号（跨班不重复；与客户端唯一游标一致）。
   *
   * 以毫秒时间戳为基数而不是从 0 开始：进程重启后序号不会回退到旧值，
   * 客户端持久化的 resumeFrom 不会把重启后的新事件误判为「已见过」。
   * 多实例仍各有独立内存缓冲/序号（需要共享 Redis 或数据库序号才能真正全局化）。
   */
  private seq = Date.now() * 1000;

  /** 每班保留的事件条数 */
  private readonly maxPerClass = 200;
  /** 超过这个时间的事件不再补发（客户端该全量拉一次了） */
  private readonly ttlMs = 5 * 60_000;

  /** 分配序号并记录事件，返回带 seq 的完整事件 */
  push(
    classCode: string,
    kind: RealtimeEventKind,
    payload: Record<string, unknown>,
  ): BufferedRealtimeEvent {
    const seq = (this.seq += 1);

    const event: BufferedRealtimeEvent = {
      seq,
      kind,
      classCode,
      at: new Date().toISOString(),
      payload,
    };

    const list = this.buffers.get(classCode) ?? [];
    list.push(event);

    /* 两个上限都要裁：条数兜住内存，时间兜住"补发太旧的没意义" */
    const cutoff = Date.now() - this.ttlMs;
    while (list.length > this.maxPerClass) list.shift();
    while (list.length > 0 && Date.parse(list[0].at) < cutoff) list.shift();

    this.buffers.set(classCode, list);
    return event;
  }

  /** 当前序号（客户端 `ready` 帧要用） */
  currentSeq(_classCode?: string): number {
    return this.seq;
  }

  /** 取 `after` 之后、仍然在窗口内的事件；`after` 为 0 表示不补发 */
  since(classCode: string, after: number): BufferedRealtimeEvent[] {
    if (!after) return [];
    const list = this.buffers.get(classCode) ?? [];
    const cutoff = Date.now() - this.ttlMs;
    return list.filter((e) => e.seq > after && Date.parse(e.at) >= cutoff);
  }
}
