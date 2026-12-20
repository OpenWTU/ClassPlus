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
  personId: string;
  sno: string;
  name: string;
  /** 这个人能收到哪些班的事件 */
  classCodes: Set<string>;
  /** 是否已完成鉴权（未鉴权的连接不收任何数据） */
  ready: boolean;
}

const SESSIONS = new WeakMap<WebSocket, ClientSession>();

/** ws 层探活：超过这个时间没回 pong/ping 就断开 */
const HEARTBEAT_MS = 60_000;
/** 单用户最大并发 WS 连接数，防恶意脚本耗尽连接与内存 */
const MAX_CONNECTIONS_PER_USER = 10;
/** 延迟鉴权（首帧 hello 带 token）等待超时 */
const HELLO_AUTH_TIMEOUT_MS = 5_000;

/**
 * 实时通道网关（v1 协议）。
 *
 * ## 安全加固要点（本次重构）
 * 1. 与 `JwtAuthGuard` 严格对齐：固定 `algorithms: ['HS256']` 与 `issuer: 'classplus'`，
 *    校验 `sub` / `aid` 为正整数，并核验 `isAccessAccountValid(personId, accountId)`，
 *    杜绝已停用/改绑账号凭未过期 token 继续窃听实时事件。
 * 2. 错误消息脱敏：`context_failed` 不再把内部异常原文吐给未认证客户端。
 * 3. 支持首帧 `hello` 鉴权（兼容旧 query `?token=`），减少 token 暴露在反代日志中的风险。
 * 4. 应用层 `ping` 同步刷新 `isAlive`，并限制单用户最大并发连接数（防资源耗尽）。
 */
@Injectable()
@WebSocketGateway({ path: '/ws' })
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  private readonly log = new Logger(RealtimeGateway.name);
  private readonly clients = new Set<WebSocket>();
  private readonly userClients = new Map<string, Set<WebSocket>>();
  private heartbeat: NodeJS.Timeout | null = null;

  constructor(
    private readonly jwt: JwtService,
    private readonly auth: AuthService,
    private readonly publisher: RealtimePublisher,
  ) {}

  afterInit(): void {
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
    this.userClients.clear();
  }

  async handleConnection(client: WebSocket, req: IncomingMessage): Promise<void> {
    if (process.env.WS_ENABLED === 'false') {
      try {
        client.close(4003, 'ws_disabled');
      } catch {
        /* 握手未完成 */
      }
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    const queryToken = (url.searchParams.get('token') ?? '').trim();
    const resumeFrom = Number(url.searchParams.get('resumeFrom') ?? '0') || 0;

    if (queryToken) {
      await this.authenticateAndAttach(client, queryToken, resumeFrom);
      return;
    }

    // 未在 query 携带 token 时，允许客户端在 5 秒内通过首帧 hello 携带 token 完成鉴权
    let authDone = false;
    const authTimer = setTimeout(() => {
      if (!authDone) this.reject(client, 'no_token', '缺少 token');
    }, HELLO_AUTH_TIMEOUT_MS);
    authTimer.unref?.();

    const onFirstMessage = (raw: unknown) => {
      if (authDone) return;
      const frame = this.parseFrame(raw);
      if (!frame || frame.type !== 'hello' || typeof frame.token !== 'string' || !frame.token.trim()) {
        authDone = true;
        clearTimeout(authTimer);
        client.off('message', onFirstMessage);
        this.reject(client, 'no_token', '缺少 token');
        return;
      }
      authDone = true;
      clearTimeout(authTimer);
      client.off('message', onFirstMessage);
      const after = Number(frame.resumeFrom ?? resumeFrom) || 0;
      void this.authenticateAndAttach(client, frame.token.trim(), after);
    };

    client.on('message', onFirstMessage);
    client.once('close', () => {
      authDone = true;
      clearTimeout(authTimer);
      client.off('message', onFirstMessage);
    });
  }

  handleDisconnect(client: WebSocket): void {
    this.clients.delete(client);
    const session = SESSIONS.get(client);
    if (session) {
      const bucket = this.userClients.get(session.personId);
      if (bucket) {
        bucket.delete(client);
        if (bucket.size === 0) this.userClients.delete(session.personId);
      }
    }
  }

  private async authenticateAndAttach(
    client: WebSocket,
    token: string,
    resumeFrom: number,
  ): Promise<void> {
    let payload: { sub?: string; aid?: string };
    try {
      payload = await this.jwt.verifyAsync<{ sub?: string; aid?: string }>(token, {
        algorithms: ['HS256'],
        issuer: 'classplus',
      });
    } catch {
      this.reject(client, 'bad_token', '登录状态无效');
      return;
    }

    let personId: bigint;
    let accountId: bigint;
    try {
      personId = BigInt(payload.sub ?? '');
      accountId = BigInt(payload.aid ?? '');
      if (personId <= 0n || accountId <= 0n) throw new Error('non-positive');
    } catch {
      this.reject(client, 'bad_token', '登录状态无效');
      return;
    }

    try {
      if (!(await this.auth.isAccessAccountValid(personId, accountId))) {
        this.reject(client, 'bad_token', '登录状态无效');
        return;
      }
    } catch (e) {
      this.log.warn(`ws account check failed: ${(e as Error).message}`);
      this.reject(client, 'context_failed', '会话校验失败');
      return;
    }

    let classCodes: Set<string>;
    let name: string;
    try {
      const ctx = await this.auth.buildContext(personId);
      if (ctx.user.status === 'left' || ctx.user.status === 'suspended') {
        this.reject(client, 'inactive', '账号已停用');
        return;
      }
      name = ctx.user.name;
      classCodes = new Set(ctx.workspaces.map((w) => w.code).filter(Boolean));
    } catch (e) {
      this.log.warn(`ws context build failed for person=${personId}: ${(e as Error).message}`);
      this.reject(client, 'context_failed', '会话加载失败');
      return;
    }

    if (client.readyState !== 1) return;

    const personKey = String(personId);
    let bucket = this.userClients.get(personKey);
    if (!bucket) {
      bucket = new Set();
      this.userClients.set(personKey, bucket);
    }
    if (bucket.size >= MAX_CONNECTIONS_PER_USER) {
      // 淘汰最早一条连接，避免多标签/异常重连把正常用户永久挡在外面
      const oldest = bucket.values().next().value as WebSocket | undefined;
      if (oldest) {
        bucket.delete(oldest);
        this.clients.delete(oldest);
        try {
          oldest.close(4008, 'too_many_connections');
        } catch {
          /* ignore */
        }
      }
    }
    bucket.add(client);

    SESSIONS.set(client, { personId: personKey, sno: `sub:${personKey}`, name, classCodes, ready: true });
    this.clients.add(client);

    const ws2 = client as WebSocket & { isAlive?: boolean };
    ws2.isAlive = true;
    client.on('pong', () => {
      ws2.isAlive = true;
    });

    client.on('message', (raw: unknown) => {
      this.onClientFrame(client, raw, classCodes);
    });

    this.log.debug(`连接建立：${name}（${classCodes.size} 个班）`);

    this.replay(client, classCodes, resumeFrom);
    this.sendReady(client, classCodes);
  }

  /* ------------------------------------------------------------ 客户端帧 */

  private parseFrame(raw: unknown): (RealtimeClientFrame & { token?: string }) | null {
    try {
      const text = typeof raw === 'string' ? raw : String(raw);
      const parsed = JSON.parse(text) as RealtimeClientFrame & { token?: string };
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  private onClientFrame(client: WebSocket, raw: unknown, classCodes: Set<string>): void {
    const frame = this.parseFrame(raw);
    if (!frame) return;

    const ws2 = client as WebSocket & { isAlive?: boolean };
    ws2.isAlive = true;

    if (frame.type === 'ping') {
      this.send(client, {
        v: REALTIME_PROTOCOL_VERSION,
        type: 'pong',
        t: typeof frame.t === 'number' ? frame.t : Date.now(),
      });
      return;
    }

    if (frame.type === 'hello') {
      const after = Number(frame.resumeFrom ?? 0) || 0;
      if (after > 0) {
        this.replay(client, classCodes, after);
        this.sendReady(client, classCodes);
      }
    }
  }

  /* ------------------------------------------------------------ 下行 */

  private replay(client: WebSocket, classCodes: Set<string>, after: number): void {
    if (!after) return;
    const events = [...classCodes]
      .flatMap((code) => this.publisher.since(code, after))
      .sort((a, b) => a.seq - b.seq);
    for (const event of events) {
      this.send(client, this.toFrame(event));
    }
  }

  private sendReady(client: WebSocket, classCodes: Set<string>): void {
    let seq = 0;
    for (const code of classCodes) seq = Math.max(seq, this.publisher.seq(code));
    this.send(client, {
      v: REALTIME_PROTOCOL_VERSION,
      type: 'ready',
      seq,
      classCodes: [...classCodes],
    });
  }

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
