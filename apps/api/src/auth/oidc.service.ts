import { Injectable, Logger, BadRequestException, ForbiddenException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../common/redis.service';

/**
 * Casdoor OIDC 客户端（授权码 + PKCE）。
 *
 * 设计取向（与旧站的关键差别）：
 *   - 旧站「只解码 id_token 不验签」被审计列为安全缺口；这里**不做本地解码判定**，
 *     而是拿 access_token 打 userinfo（TLS 保护的权威端点）取身份。
 *   - state + code_verifier 存在进程内 Map（单实例部署，10 分钟 TTL），
 *     不用无状态 cookie，避免签名密钥与主 JWT 混用。
 *   - 绑定策略：先按 (provider='casdoor', subject=Casdoor user id) 找；找不到再用
 *     学号匹配 Person 并自动建绑定；匹配不上拒绝登录并记审计。
 */

interface PendingFlow {
  verifier: string;
  nonce: string;
  createdAt: number;
  returnTo: string;
}

const FLOW_TTL_MS = 10 * 60 * 1000;
/** 未完成登录流程的硬上限：/authorize 公开可达，不能让 Map 被随机请求撑爆 */
const MAX_FLOWS = 5000;
/** Casdoor 回源超时：token/userinfo 都不能无限挂住一个登录请求 */
const OIDC_HTTP_TIMEOUT_MS = 5000;

@Injectable()
export class OidcService {
  private readonly logger = new Logger('CasdoorOIDC');
  private readonly flows = new Map<string, PendingFlow>();

  constructor(@Optional() private readonly redis?: RedisService) {}

  private get issuer(): string {
    return (process.env.CASDOOR_ISSUER ?? '').replace(/\/+$/, '');
  }
  private get clientId(): string {
    return process.env.CASDOOR_CLIENT_ID ?? '';
  }
  private get clientSecret(): string {
    return process.env.CASDOOR_CLIENT_SECRET ?? '';
  }
  private get redirectUri(): string {
    return process.env.CASDOOR_REDIRECT_URI ?? '';
  }

  get enabled(): boolean {
    return Boolean(this.issuer && this.clientId && this.clientSecret && this.redirectUri);
  }

  /**
   * 生成授权跳转地址与 state。未配置时抛 503，让前端能显示"未启用"而不是白屏。
   *
   * state 需要由调用方同时写入浏览器 cookie 并在回调时比对 ——
   * 否则任何调用过 /authorize 的人都能把自己的 state 复用给受害者（登录 CSRF）。
   */
  buildAuthorizeUrl(returnTo = '/'): { url: string; state: string } {
    if (!this.enabled) {
      throw new ServiceUnavailableException({
        code: 'sso_unavailable',
        message: '第三方登录未配置',
        details: { missing: ['CASDOOR_ISSUER', 'CASDOOR_CLIENT_ID', 'CASDOOR_CLIENT_SECRET', 'CASDOOR_REDIRECT_URI'].filter((k) => !(process.env[k] ?? '').trim()) },
      });
    }
    this.gc();
    if (this.flows.size >= MAX_FLOWS) {
      // Map 按插入顺序，先丢最早创建的那批（过期项已被 gc 清掉）
      const overflow = this.flows.size - MAX_FLOWS + 1;
      let dropped = 0;
      for (const key of this.flows.keys()) {
        this.flows.delete(key);
        if (++dropped >= overflow) break;
      }
    }

    const state = randomBytes(24).toString('base64url');
    const nonce = randomBytes(16).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    const flow: PendingFlow = { verifier, nonce, createdAt: Date.now(), returnTo };
    this.flows.set(state, flow);
    if (this.redis?.enabled) {
      void this.redis.setEx(`cp:oidc:flow:${state}`, Math.ceil(FLOW_TTL_MS / 1000), JSON.stringify(flow));
    }

    const q = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: this.redirectUri,
      scope: 'openid profile email',
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    return { url: `${this.issuer}/login/oauth/authorize?${q.toString()}`, state };
  }

  private gc() {
    const now = Date.now();
    for (const [k, v] of this.flows) if (now - v.createdAt > FLOW_TTL_MS) this.flows.delete(k);
  }

  /** 用 code 换 token，再用 access_token 查 userinfo。返回 Casdoor 身份。 */
  async exchange(code: string, state: string): Promise<{ subject: string; username: string; displayName: string; email?: string; returnTo: string }> {
    this.gc();
    let flow = this.flows.get(state);
    if (flow) {
      this.flows.delete(state); // 一次性
      if (this.redis?.enabled) void this.redis.del(`cp:oidc:flow:${state}`);
    } else if (this.redis?.enabled) {
      const raw = await this.redis.get(`cp:oidc:flow:${state}`);
      if (raw) {
        await this.redis.del(`cp:oidc:flow:${state}`);
        try {
          flow = JSON.parse(raw) as PendingFlow;
        } catch {
          flow = undefined;
        }
      }
    }
    if (!flow) throw new BadRequestException({ code: 'bad_state', message: '登录会话已过期，请重新发起登录' });

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      code,
      redirect_uri: this.redirectUri,
      code_verifier: flow.verifier,
    });

    let tokenRes: Response;
    let tokenJson: Record<string, unknown>;
    const tokenCtrl = new AbortController();
    const tokenTimer = setTimeout(() => tokenCtrl.abort(), OIDC_HTTP_TIMEOUT_MS);
    try {
      tokenRes = await fetch(`${this.issuer}/api/login/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: tokenCtrl.signal,
      });
      // 读取响应体也必须受同一个超时约束（只拿到响应头后卡住同样会挂住请求）。
      // Abort 必须冒到外层 catch 走 sso_unreachable；只有非 JSON 响应体才降级为 {}
      try {
        tokenJson = (await tokenRes.json()) as Record<string, unknown>;
      } catch (e) {
        if (tokenCtrl.signal.aborted || (e as { name?: string })?.name === 'AbortError') throw e;
        tokenJson = {};
      }
    } catch (e) {
      this.logger.error(`换取 token 失败：${(e as Error).message}`);
      throw new ServiceUnavailableException({ code: 'sso_unreachable', message: '第三方登录服务不可达' });
    } finally {
      clearTimeout(tokenTimer);
    }
    const accessToken = tokenJson.access_token as string | undefined;
    if (!tokenRes.ok || !accessToken) {
      this.logger.warn(`token 端点返回 ${tokenRes.status}: ${JSON.stringify(tokenJson).slice(0, 200)}`);
      throw new BadRequestException({ code: 'sso_token_failed', message: '第三方登录校验失败' });
    }

    // 用 userinfo 取权威身份（不本地解码 id_token）
    let uiRes: Response;
    let ui: Record<string, unknown>;
    const uiCtrl = new AbortController();
    const uiTimer = setTimeout(() => uiCtrl.abort(), OIDC_HTTP_TIMEOUT_MS);
    try {
      uiRes = await fetch(`${this.issuer}/api/userinfo`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: uiCtrl.signal,
      });
      try {
        ui = (await uiRes.json()) as Record<string, unknown>;
      } catch (e) {
        if (uiCtrl.signal.aborted || (e as { name?: string })?.name === 'AbortError') throw e;
        ui = {};
      }
    } catch (e) {
      this.logger.error(`获取 userinfo 失败：${(e as Error).message}`);
      throw new ServiceUnavailableException({ code: 'sso_unreachable', message: '第三方登录服务不可达' });
    } finally {
      clearTimeout(uiTimer);
    }
    if (!uiRes.ok) {
      throw new BadRequestException({ code: 'sso_userinfo_failed', message: '无法获取第三方身份信息' });
    }

    const subject = String(ui.sub ?? ui.id ?? '');
    const username = String(ui.preferred_username ?? ui.name ?? '');
    const displayName = String(ui.displayName ?? ui.name ?? username);
    const email = ui.email ? String(ui.email) : undefined;
    if (!subject) throw new BadRequestException({ code: 'sso_no_subject', message: '第三方身份缺少唯一标识' });

    return { subject, username, displayName, email, returnTo: flow.returnTo };
  }
}
