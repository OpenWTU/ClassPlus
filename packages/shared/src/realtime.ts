/**
 * 实时通道协议 v1 —— **服务端与所有客户端共用这一份**。
 *
 * ## 为什么要有版本号
 *
 * 协议一定会演进（将来要加 ack、加二进制帧）。没有 `v` 字段时，
 * 第一次改动就必须让新旧客户端互斥 —— 而 APK 一旦发出去就收不回来。
 *
 * ## 为什么要有 seq
 *
 * 断线重连后能靠 `resumeFrom` **补发**，不必重拉全量。
 * 之前的实现没有序号，Android 一断线就只能退回 60 秒轮询，
 * 本质原因就是"不知道漏了什么"。
 *
 * ## 为什么 type 与 kind 分开
 *
 * `type` 是**传输层**语义（hello / event / ping / ready / auth.failed），
 * `kind` 是**业务事件**名（notice.published / checkin.count …）。
 * 混在一起会让"加一个心跳"看起来像"加一个业务事件"，
 * 客户端的 switch 也会越写越长。
 */

export const REALTIME_PROTOCOL_VERSION = 1;

/** 业务事件名。新增事件只允许追加，不允许改名（客户端按字符串匹配） */
export const REALTIME_EVENT_KINDS = [
  'notice.published',
  'notice.read',
  'checkin.opened',
  'checkin.count',
  'signup.waitlist.promoted',
  'todo.changed',
  /** 班委扫学生个人码代签/代签退成功：客户端按 payload.sno 判断是否本人并跳转活动页 */
  'checkin.recorded',
] as const;

export type RealtimeEventKind = (typeof REALTIME_EVENT_KINDS)[number];

/** 客户端 → 服务端 */
export type RealtimeClientFrame =
  /**
   * `hello` 可以带 `resumeFrom`：重连时告诉服务端"我已经看到第 N 条"，
   * 服务端把 N 之后的事件补发过来。带 token 的形式用于将来去掉 query 传参。
   */
  | { v: 1; type: 'hello'; token?: string; resumeFrom?: number }
  | { v: 1; type: 'ping'; t?: number };

/** 服务端 → 客户端 */
export type RealtimeServerFrame =
  | { v: 1; type: 'ready'; seq: number; classCodes: string[] }
  | {
      v: 1;
      type: 'event';
      seq: number;
      kind: RealtimeEventKind;
      classCode: string;
      at: string;
      payload: Record<string, unknown>;
    }
  | { v: 1; type: 'pong'; t: number }
  | { v: 1; type: 'auth.failed'; code: string; message: string };

/**
 * `checkin.count` 的负载 —— 合并上报。
 *
 * 签到高峰会有三十个人同时进来，逐条推会把 WS 变成刷屏。
 * 服务端按班级 **5 秒合并一次**，只发最新的计数。
 */
export interface CheckinCountPayload {
  activityId: string;
  present: number;
  late: number;
  absent: number;
  total: number;
}

/** 一条事件在服务端环形缓冲里的形状 */
export interface BufferedRealtimeEvent {
  seq: number;
  kind: RealtimeEventKind;
  classCode: string;
  at: string;
  payload: Record<string, unknown>;
}
