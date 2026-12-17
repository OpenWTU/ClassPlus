import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import {
  REALTIME_PROTOCOL_VERSION,
  type BufferedRealtimeEvent,
  type RealtimeClientFrame,
} from '@classplus/shared';
import { AuthService } from '../../auth/auth.service';
import { RealtimePublisher } from './realtime.publisher';

/** 挂在每个连接上的会话信息 */
interface ClientSession {
  sno: string;
  name: string;
  /** 这个人能收到哪些班的事件 */
  classCodes: Set<string>;
  /** 是否已完成鉴权（未鉴权的连接不收任何数据） */
  ready: boolean;
}

const SESSIONS = new WeakMap<WebSocket, ClientSession>();

/** ws 层探活：超过这个时间没回 pong 就断开（客户端 25s 一次 ping，留一倍余量） */
const HEARTBEAT_MS = 60_000;

/**
 * 实时通道网关（v1 协议）。
 *
 * ```
 * wss://<host>/ws?token=<accessToken>[&resumeFrom=<seq>]
 * ```
 *
 * ## 与旧版的差别（这次重构的核心）
 *
 * | 项 | 旧 | 新 |
 * |---|---|---|
 * | 协议版本 | 无 | `v: 1` |
 * | 序号 | 无 | 全局单调 `seq`（按班分桶缓冲），重连可 `resumeFrom` 补发 |
 * | 事件名 | `type` 兼作业务名 | `type`（传输）+ `kind`（业务）分开 |
 * | 心跳 | 只有 ws 层 ping | ws ping **+** 应用层 `ping/pong`（Web 拿不到 ws 控制帧） |
 * | 旧客户端 | — | **不再兼容**：协议 v0 的帧已删除（客户端最低版本闸门兜底） |
 *
 * ## 鉴权为什么走 query
 *
 * 浏览器 WebSocket 握手不能自定义头，query 是唯一两端通用的方式。
 * 新协议允许在首帧 `hello` 里再带 token（将来可以彻底去掉 query 传参）。
 *
 * ## 断线由客户端负责
 *
 * 服务端不做重连策略。客户端按指数退避（1s→30s）重连，并带上
 * `resumeFrom`；不在窗口内的（>5 分钟）由客户端自己全量拉一次。
 */
@Injectable()
@WebSocketGateway({ path: '/ws' })
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  private readonly log = new Logger(RealtimeGateway.name);
  private readonly clients = new Set<WebSocket>();
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(
    private readonly jwt: JwtService,
    private readonly auth: AuthService,
    private readonly publisher: RealtimePublisher,
  ) {}

  afterInit(): void {
    // 把广播能力交给业务侧，避免它们直接依赖网关
    this.publisher.attach((event) => this.broadcast(event));

    this.heartbeat = setInterval(() => {
      for (const ws of this.clients) {
        const ws2 = ws as WebSocket & { isAlive?: boolean };
        if (ws2.isAlive === false) {
          ws2.terminate();
          continue;
        }
        ws2.isAlive = false;
        try {
          ws.ping();
        } catch {
          ws.terminate();
        }
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref?.();
    this.log.log(`实时网关就绪：/ws（协议 v${REALTIME_PROTOCOL_VERSION}）`);
  }

  onModuleDestroy(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const ws of this.clients) {
      try {
        ws.close(1001, 'server shutting down');
      } catch {
        /* 已经关了 */
      }
    }
    this.clients.clear();
  }

  /**
   * 握手后立刻鉴权；失败**不抛异常**，发 `auth.failed` 再关闭。
   * 抛异常在 ws 适配器里会变成难读的 500，客户端也拿不到原因。
   */
  async handleConnection(client: WebSocket, req: IncomingMessage): Promise<void> {
    /*
      总闸：`WS_ENABLED=false` 时直接拒连。
      用 4003（"服务不可用"语义）而不是 4001：4001 会让客户端以为是鉴权问题
      并停止重连，而这里它应该退回轮询、稍后再试。
    */
    if (process.env.WS_ENABLED === 'false') {
      try {
        client.close(4003, 'ws_disabled');
      } catch {
        /* 握手未完成 */
      }
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    const token = url.searchParams.get('token') ?? '';
    /** 旧客户端不认识 resumeFrom，忽略即可 */
    const resumeFrom = Number(url.searchParams.get('resumeFrom') ?? '0') || 0;

    if (!token) {
      this.reject(client, 'no_token', '缺少 token');
      return;
    }

    let sub: string;
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string }>(token);
      sub = payload.sub;
    } catch {
      this.reject(client, 'bad_token', '登录状态无效');
      return;
    }

    let classCodes: Set<string>;
    let name: string;
    try {
      const ctx = await this.auth.buildContext(BigInt(sub));
      if (ctx.user.status === 'left' || ctx.user.status === 'suspended') {
        this.reject(client, 'inactive', '账号已停用');
        return;
      }
      name = ctx.user.name;
      classCodes = new Set(ctx.workspaces.map((w) => w.code).filter(Boolean));
    } catch (e) {
      this.reject(client, 'context_failed', (e as Error).message);
      return;
    }

    /*
      鉴权期间客户端可能已经断开。Nest 的 handleDisconnect 那时还没把这连接
      放进 clients（我们尚未 add），close 事件已经错过；继续往下执行会把一个
      已关闭的 socket 永久留在 clients 里。握手结束前再确认一次状态。
    */
    if (client.readyState !== 1) return;

    SESSIONS.set(client, { sno: `sub:${sub}`, name, classCodes, ready: true });
    this.clients.add(client);

    const ws2 = client as WebSocket & { isAlive?: boolean };
    ws2.isAlive = true;
    client.on('pong', () => {
      ws2.isAlive = true;
    });

    /* 应用层帧：心跳应答 + 可选 hello（带 token / resumeFrom 的重连语义） */
    client.on('message', (raw: unknown) => {
      this.onClientFrame(client, raw, classCodes);
    });

    this.log.debug(`连接建立：${name}（${classCodes.size} 个班）`);

    /*
      先补发，再发 ready：客户端按序处理即可，
      不会出现"ready 说 seq=130，却先收到 128、129"的错位。
    */
    this.replay(client, classCodes, resumeFrom);
    this.sendReady(client, classCodes);
  }

  handleDisconnect(client: WebSocket): void {
    this.clients.delete(client);
  }

  /* ------------------------------------------------------------ 客户端帧 */

  private onClientFrame(client: WebSocket, raw: unknown, classCodes: Set<string>): void {
    let frame: RealtimeClientFrame | null = null;
    try {
      const text = typeof raw === 'string' ? raw : String(raw);
      frame = JSON.parse(text) as RealtimeClientFrame;
    } catch {
      return; // 非法帧直接忽略，绝不因此断连接
    }
    if (!frame || typeof frame !== 'object') return;

    if (frame.type === 'ping') {
      this.send(client, {
        v: REALTIME_PROTOCOL_VERSION,
        type: 'pong',
        t: typeof frame.t === 'number' ? frame.t : Date.now(),
      });
      return;
    }

    if (frame.type === 'hello') {
      /*
        hello 主要用于重连：客户端可能在握手时不知道 resumeFrom
        （比如刷新页面前才记下 seq），所以在首帧里补一次。
      */
      const after = Number(frame.resumeFrom ?? 0) || 0;
      if (after > 0) {
        this.replay(client, classCodes, after);
        this.sendReady(client, classCodes);
      }
    }
  }

  /* ------------------------------------------------------------ 下行 */

  /** 补发漏掉的事件：按班取桶后必须再按全局 seq 合并排序 */
  private replay(client: WebSocket, classCodes: Set<string>, after: number): void {
    if (!after) return;
    /*
      客户端只有一个全局游标并丢弃 seq <= 已见最大值的事件。若按班级顺序直接
      发送，B 班 102 会先于 A 班 101 到达，101 随即被客户端当成重复丢掉。
      因此先收集所有目标班的事件，再按全局 seq 升序补发。
    */
    const events = [...classCodes]
      .flatMap((code) => this.publisher.since(code, after))
      .sort((a, b) => a.seq - b.seq);
    for (const event of events) {
      this.send(client, this.toFrame(event));
    }
  }

  private sendReady(client: WebSocket, classCodes: Set<string>): void {
    /* 多班时取最大 seq：客户端只要"至少看到这个数"即可，无需按班维护游标 */
    let seq = 0;
    for (const code of classCodes) seq = Math.max(seq, this.publisher.seq(code));
    this.send(client, {
      v: REALTIME_PROTOCOL_VERSION,
      type: 'ready',
      seq,
      classCodes: [...classCodes],
    });
  }

  /** 推给某个班的所有在线连接，返回实际送达数 */
  private broadcast(event: BufferedRealtimeEvent): number {
    let sent = 0;
    for (const ws of this.clients) {
      const session = SESSIONS.get(ws);
      if (!session?.ready) continue;
      if (!session.classCodes.has(event.classCode)) continue;
      if (this.send(ws, this.toFrame(event))) sent++;
    }
    return sent;
  }

  private toFrame(event: BufferedRealtimeEvent) {
    return {
      v: REALTIME_PROTOCOL_VERSION,
      type: 'event' as const,
      seq: event.seq,
      kind: event.kind,
      classCode: event.classCode,
      at: event.at,
      payload: event.payload,
    };
  }

  private send(client: WebSocket, payload: unknown): boolean {
    // readyState 1 === OPEN
    if (client.readyState !== 1) return false;
    try {
      client.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private reject(client: WebSocket, code: string, message: string): void {
    this.send(client, { v: REALTIME_PROTOCOL_VERSION, type: 'auth.failed', code, message });
    try {
      client.close(4001, code);
    } catch {
      /* 握手未完成时 close 可能抛 */
    }
  }
}
