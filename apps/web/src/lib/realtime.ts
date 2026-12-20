/**
 * 实时通道客户端（协议 v1）—— **Web 侧唯一实现**。
 *
 * ## 它解决的问题
 *
 * 重构前：服务端有 WS，但**只有 Android 连**；Web 首页靠 `refetchInterval: 60_000`
 * 轮询，通知要等下一轮才出现。同一条信息三套消费方式（WS / 60s 轮询 / 大屏 10s 轮询）。
 *
 * 现在：一个连接管理器，所有页面通过 `subscribeRealtime` 订阅事件，
 * 再按事件去 invalidate 对应的 query key —— **数据仍然只有一份来源（HTTP）**，
 * WS 只负责"什么时候该重新拉"。
 *
 * ## 为什么不让 WS 直接送数据
 *
 * 如果 WS 推送正文，客户端就要维护"推送来的数据"和"拉取来的数据"两份状态，
 * 迟早不一致（编辑、删除、权限变化都只体现在 HTTP 那边）。
 * 所以协议里 payload 故意做得很小，客户端收到事件就去 invalidate。
 *
 * ## 断线策略
 *
 * | 情况 | 行为 |
 * |---|---|
 * | 断线 | 指数退避 1s → 2s → 4s … 上限 30s，带 `resumeFrom` 补发 |
 * | 页面不可见 | 断开，避免后台耗电与无意义重连 |
 * | 回到前台 | 立即重连（不等待退避计时器） |
 * | `auth.failed` | 停止重连，交给上层跳登录 |
 */

import {
  REALTIME_PROTOCOL_VERSION,
  type RealtimeServerFrame,
  type RealtimeEventKind,
} from '@classplus/shared';
import { tokenStore } from '@/lib/api';

export type RealtimeState = 'idle' | 'connecting' | 'open' | 'closed';

export interface RealtimeEvent {
  kind: RealtimeEventKind;
  classCode: string;
  seq: number;
  at: string;
  payload: Record<string, unknown>;
}

type EventHandler = (event: RealtimeEvent) => void;
type StateHandler = (state: RealtimeState) => void;

/** 心跳间隔：服务端 60s 无 pong 才断，客户端 25s 一次留足余量 */
const PING_MS = 25_000;
const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

const WS_PATH = '/ws';

class RealtimeClient {
  private socket: WebSocket | null = null;
  private state: RealtimeState = 'idle';
  private backoff = BACKOFF_MIN_MS;
  private retryTimer: number | null = null;
  private pingTimer: number | null = null;
  private listeners = new Set<EventHandler>();
  private stateListeners = new Set<StateHandler>();
  /** 已处理的最大序号，用于重连补发 */
  private seq = 0;
  /** 鉴权失败后不再重连，直到上层明确要求重开 */
  private fatal = false;
  private started = false;
  private removeTokenListener: (() => void) | null = null;

  start(): void {
    if (this.started) return;
    this.started = true;
    this.fatal = false;
    this.removeTokenListener = tokenStore.onChange(this.onTokenChange);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.connect();
  }

  stop(): void {
    this.started = false;
    this.fatal = false;
    this.seq = 0;
    this.backoff = BACKOFF_MIN_MS;
    this.removeTokenListener?.();
    this.removeTokenListener = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.clearTimers();
    this.close();
    this.setState('idle');
  }

  /** 上层（登录/切工作区）需要重开时调用 */
  restart(): void {
    this.fatal = false;
    this.seq = 0;
    this.backoff = BACKOFF_MIN_MS;
    if (this.started) {
      this.close();
      this.connect();
    }
  }

  subscribe(handler: EventHandler): () => void {
    this.listeners.add(handler);
    /* 第一次有人订阅时才真正连，避免没人用的页面白建连接 */
    this.start();
    return () => {
      this.listeners.delete(handler);
      // 最后一个订阅方（例如登出后的 AppShell）卸载时断开，不能把旧会话连接留在后台。
      if (this.listeners.size === 0) this.stop();
    };
  }

  onState(handler: StateHandler): () => void {
    this.stateListeners.add(handler);
    handler(this.state);
    return () => this.stateListeners.delete(handler);
  }

  /* ------------------------------------------------------------ 连接 */

  private connect(): void {
    if (this.fatal) return;
    if (document.visibilityState === 'hidden') return;

    const token = tokenStore.access();
    if (!token) return;

    this.clearRetry();
    this.setState('connecting');

    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const url = new URL(`${scheme}://${window.location.host}${WS_PATH}`);
    /*
      安全加固：不再把 JWT 放进 URL query（防止进入 Nginx access log 与代理历史），
      改为握手后在首帧 hello 里发送 token 与 resumeFrom。
    */
    if (this.seq > 0) url.searchParams.set('resumeFrom', String(this.seq));

    let socket: WebSocket;
    try {
      socket = new WebSocket(url.toString());
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      this.backoff = BACKOFF_MIN_MS;
      this.setState('open');
      this.startPing();
      /* 首帧 hello 携带鉴权 token 与 resumeFrom，避免 JWT 暴露在 URL query 中 */
      this.send({ v: REALTIME_PROTOCOL_VERSION, type: 'hello', token, resumeFrom: this.seq });
    };

    socket.onmessage = (ev) => this.onFrame(ev.data);

    socket.onerror = () => {
      /* onerror 之后一定会有 onclose，重连逻辑放在 onclose 里，避免双触发 */
    };

    socket.onclose = (ev) => {
      this.stopPing();
      this.socket = null;
      /*
        4001 = 服务端鉴权失败（auth.failed 已先发过一帧）。
        这种情况重连也没意义，等上层重新登录后 restart()。
      */
      if (ev.code === 4001) {
        this.fatal = true;
        this.setState('closed');
        return;
      }
      /*
        4003 = 服务端把实时通道关闸了（`WS_ENABLED=false`）。
        这时不该频繁重试：直接把退避拉到上限，等它恢复。
        页面本身还有 HTTP 轮询兜底，功能不受影响。
      */
      if (ev.code === 4003) {
        this.backoff = BACKOFF_MAX_MS;
      }
      this.setState('closed');
      this.scheduleReconnect();
    };
  }

  private onFrame(raw: unknown): void {
    let frame: RealtimeServerFrame;
    try {
      frame = JSON.parse(String(raw)) as RealtimeServerFrame;
    } catch {
      return;
    }

    if (frame.type === 'pong') return;

    if (frame.type === 'ready') {
      if (typeof frame.seq === 'number' && frame.seq > this.seq) this.seq = frame.seq;
      return;
    }

    if (frame.type === 'auth.failed') {
      this.fatal = true;
      this.close();
      this.setState('closed');
      return;
    }

    if (frame.type === 'event') {
      /*
        补发与实时可能交错到达（先 replay 再 ready）。按 seq 去重，
        保证每个事件只触发一次 invalidate —— 重复 invalidate 会让
        同一秒内发出好几次完全相同的请求。
      */
      if (frame.seq <= this.seq) return;
      this.seq = frame.seq;
      const event: RealtimeEvent = {
        kind: frame.kind,
        classCode: frame.classCode,
        seq: frame.seq,
        at: frame.at,
        payload: frame.payload ?? {},
      };
      for (const handler of this.listeners) {
        try {
          handler(event);
        } catch {
          /* 单个订阅方出错不影响其它订阅方 */
        }
      }
    }
  }

  /* ------------------------------------------------------------ 定时器 */

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      this.send({ v: REALTIME_PROTOCOL_VERSION, type: 'ping', t: Date.now() });
    }, PING_MS);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (!this.started || this.fatal) return;
    if (document.visibilityState === 'hidden') return;
    this.clearRetry();
    const delay = this.backoff;
    this.backoff = Math.min(this.backoff * 2, BACKOFF_MAX_MS);
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearRetry();
    this.stopPing();
  }

  private close(): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      /* 已经关了 */
    }
  }

  private send(payload: unknown): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    try {
      this.socket.send(JSON.stringify(payload));
    } catch {
      /* 发送失败交给 onclose 统一处理 */
    }
  }

  private setState(next: RealtimeState): void {
    if (this.state === next) return;
    this.state = next;
    for (const handler of this.stateListeners) {
      try {
        handler(next);
      } catch {
        /* 订阅方异常不影响连接 */
      }
    }
  }

  /**
   * 页面不可见时断开：后台连接既不省电也没意义（浏览器会限流定时器）。
   * 回到前台立刻连，且**重置退避** —— 用户手动切回来，不该等 30 秒。
   */
  private onVisibility = (): void => {
    if (document.visibilityState === 'hidden') {
      this.clearTimers();
      this.close();
      this.setState('idle');
      return;
    }
    this.backoff = BACKOFF_MIN_MS;
    this.connect();
  };

  /**
   * token 变化后的自愈：
   *   · 清空（登出/失效）→ 立刻断开，避免旧连接继续收事件；
   *   · 刷新出新 token → 重新连接因过期而被服务端以 4001 拒绝的通道。
   * 正常在线时的 token 刷新不需要重建连接。
   */
  private onTokenChange = (): void => {
    if (!this.started) return;
    if (!tokenStore.access()) {
      // 保持订阅与 token 监听，AppShell 随后会因匿名态卸载并 stop；
      // 若同一页面内很快又写入新 token，也还能直接恢复连接。
      this.clearTimers();
      this.close();
      this.fatal = false;
      this.setState('idle');
      return;
    }
    if (this.fatal || !this.socket) {
      this.fatal = false;
      this.connect();
    }
  };
}

/** 全局唯一实例：多个页面订阅同一条连接，不各自建连 */
export const realtime = new RealtimeClient();
