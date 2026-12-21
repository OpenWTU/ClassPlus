import { Injectable, UnauthorizedException, BadRequestException, ForbiddenException, HttpException, HttpStatus, Optional } from '@nestjs/common';
import { RedisService } from '../common/redis.service';
import type { AuthContext, WorkspaceItem, ExternalMemberRole } from '@classplus/shared';
import { IDENTITY_TO_EXTERNAL, MANAGE_ROLES, PLATFORM_ROLES, normalizeRole, roleRank } from '@classplus/shared';
import { PrismaService } from '../prisma/prisma.service';
import { TokenService, TokenPair } from './token.service';
import { hashPassword, verifyPassword } from '../common/crypto';
import { LOGIN_ACCOUNT_RULE, LOGIN_IP_RULE, RateLimiter } from '../common/rate-limit';

/** 工作区上下文短缓存：1 核机器上避免每请求 3 次查询；角色变更最迟 5 秒生效 */
const CTX_TTL_MS = 5000;
/** 上下文缓存上限：防止长期运行实例下内存无限增长 */
const MAX_CTX_CACHE = 2000;

/** Casdoor 回源限流窗口与上限（同一学号） */
const CASDOOR_RULE = { windowMs: 5 * 60_000, max: 6 };

@Injectable()
export class AuthService {
  /** 登录限流：账号维度 + IP 维度（见 rate-limit.ts 的取舍说明） */
  private readonly loginLimiter = new RateLimiter();

  private readonly cache = new Map<string, { at: number; ctx: AuthContext }>();
  /** 回源 Casdoor 的次数统计（复用有键数上限的限流器，防止随机学号撑爆内存） */
  private readonly casdoorLimiter = new RateLimiter();

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    @Optional() private readonly redis?: RedisService,
  ) {
    if (this.redis?.enabled) {
      void this.redis.subscribe('cp:auth:invalidate', (personId) => {
        if (personId) this.cache.delete(personId);
      });
    }
  }

  async login(
    sno: string,
    password: string,
    ua?: string,
    ip?: string,
    deviceId?: string,
    deviceKey?: string,
  ) {
    /**
     * 登录限流（安全审查 H3）。放在最前面 —— 在昂贵的 scrypt 之前挡住。
     *
     * 账号维度防定向爆破，IP 维度防"换号扫"。
     * 注意这里只**判**不记：成功登录不该消耗配额，
     * 失败时才在下面的分支里 `hit()`。
     */
    const accountKey = `login:sno:${sno}`;
    const ipKey = ip ? `login:ip:${ip}` : null;
    if (
      this.loginLimiter.exceeded(accountKey, LOGIN_ACCOUNT_RULE) ||
      (ipKey && this.loginLimiter.exceeded(ipKey, LOGIN_IP_RULE))
    ) {
      throw new HttpException(
        { code: 'too_many_attempts', message: '密码错误次数过多，请 5 分钟后再试' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    let account = await this.prisma.account.findFirst({
      where: { provider: 'local', subject: sno },
      include: { person: true },
    });

    /**
     * 被停用的本地账号不能借 Casdoor 回源复活。
     * 停用状态是明确的拒绝信号（OIDC 回调同样拒绝 disabledAt 的账号），
     * 这里直接按凭据错误处理，不再尝试回源覆盖密码。
     */
    if (account?.disabledAt) {
      throw new UnauthorizedException({ code: 'bad_credentials', message: '学号或密码错误' });
    }

    // ① 本地优先：有账号且校验通过就直接登录，不打扰 Casdoor。
    const localOk = Boolean(
      account && !account.disabledAt && account.passwordHash &&
      (await verifyPassword(password, account.passwordHash)),
    );

    if (!localOk) {
      // 本地口令不通过：**任何**后续失败路径都留下一次计数
      this.loginLimiter.hit(accountKey, LOGIN_ACCOUNT_RULE);
      if (ipKey) this.loginLimiter.hit(ipKey, LOGIN_IP_RULE);

      // ② 本地不通 → 拿表单原样回源 Casdoor 校验。
      //    命中说明这个人还停在 SSO 那边（迁移时没同步密码，或本地还没建号）。
      if (!this.casdoorBudget(sno)) {
        throw new HttpException(
          { code: 'too_many_attempts', message: '密码错误次数过多，请 5 分钟后再试' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      const casdoorOk = await this.verifyWithCasdoor(sno, password);
      if (!casdoorOk) {
        throw new UnauthorizedException({ code: 'bad_credentials', message: '学号或密码错误' });
      }
      // ③ Casdoor 认了 → 静默落库，下次直接走本地，不再回源。
      account = await this.adoptFromCasdoor(sno, password);
    }

    if (!account || account.disabledAt) {
      throw new UnauthorizedException({ code: 'bad_credentials', message: '学号或密码错误' });
    }
    if (account.person.status === 'left') throw new ForbiddenException({ code: 'left', message: '账号已离班，请联系班长' });
    // 休学（suspended）与离班一样不能登录；JWT 守卫与 OIDC 回调也按 active 判定
    if (account.person.status !== 'active') {
      throw new ForbiddenException({ code: 'inactive', message: '账号已停用' });
    }

    // 凭据已确认，接下来才看设备维度的异常 —— 放前面会让攻击者拿 429/401 的差别探测账号
    await this.guardDeviceSwitching(deviceId, deviceKey, sno, ip, ua);

    await this.prisma.account.update({ where: { id: account.id }, data: { lastLoginAt: new Date() } });
    const pair = await this.tokens.issue(account.id, account.personId, account.person.sno, ua, ip);
    this.cache.delete(String(account.personId));
    // 成功只清零本账号的失败计数；IP 失败桶不能整桶清空，
    // 否则攻击者用自有账号成功登录一次就能重置跨账号爆破预算。
    this.loginLimiter.reset(accountKey);
    return { ...pair, mustChangePassword: account.mustChangePassword };
  }

  /**
   * 一台设备 2 小时内只能有一个账号。
   *
   * 规则（2026-12-06 定）：
   *   - 同一账号重复登录：放行，并刷新冷却起点（从最后一次登录算 2 小时）
   *   - 换成另一个账号：拒绝
   *   - 换浏览器但同一台机器：也拒绝（靠 deviceKey 认出来）
   *   - 同型号的另一台手机：deviceKey 会撞，但 deviceId 不同；
   *     当这个 key 历史对应过 ≥2 个 deviceId 时判定为「碰撞」而不是「换浏览器」，放行
   *
   * 为什么需要碰撞例外：一个班十几台 iPhone 13，硬件维度算出来完全一样。
   * 不加这条，第二个同学拿自己的手机登录就会被拒 2 小时。
   * 而真正的「换浏览器」特征是：这个 deviceKey 历史上只出现过 1 个 deviceId ——
   * 那唯一的浏览器就是原来那台，新出现的浏览器必然是同机换的。
   *
   * 阈值可配：LOGIN_DEVICE_WINDOW_MIN（分钟，默认 120）、
   *          LOGIN_DEVICE_MAX_ACCOUNTS（默认 1）；设 0 关闭整段检测。
   */
  private async guardDeviceSwitching(
    deviceId: string | undefined,
    deviceKey: string | undefined,
    sno: string,
    ip?: string,
    ua?: string,
    /**
     * 客户端种类：`web` | `app`。
     *
     * 为什么必须按种类隔离比对：手机 App 与同机浏览器算出的 `deviceKey`
     * 相同但 `deviceId` 不同。App 登录一次就把该 key 的 deviceId 数量
     * 撑到 ≥2，而 ② 里「owners.length === 1 才算同机换浏览器」那条
     * 从此对该机**永久失效**。按种类分开比，两条规则互不污染。
     */
    clientKind: 'web' | 'app' = 'web',
  ): Promise<void> {
    const did = deviceId?.trim();
    const dkey = deviceKey?.trim();
    if (!did && !dkey) return; // 老客户端没指纹：不检测，只留痕

    const maxAccounts = Number(process.env.LOGIN_DEVICE_MAX_ACCOUNTS ?? 1);
    if (!Number.isFinite(maxAccounts) || maxAccounts <= 0) return;
    const windowMin = Number(process.env.LOGIN_DEVICE_WINDOW_MIN ?? 120);
    const since = new Date(Date.now() - Math.max(1, windowMin) * 60_000);
    const hm = `${Math.round(windowMin / 60)} 小时`;

    // ① 同一浏览器：命中就一定拦（不存在碰撞问题）
    if (did) {
      const rows = await this.prisma.loginDevice.findMany({
        where: { deviceId: did, clientKind, loggedAt: { gte: since } },
        select: { personSno: true },
        distinct: ['personSno'],
      });
      const snos = new Set(rows.map((r) => r.personSno));
      snos.add(sno);
      if (snos.size > maxAccounts) {
        throw new HttpException(
          {
            code: 'device_account_switch',
            message: `这台设备 ${hm}内已经登录过 ${snos.size} 个账号，请用自己的手机登录`,
            details: { windowMin, maxAccounts, accounts: snos.size, via: 'browser' },
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    // ② 同一台设备（跨浏览器）
    if (dkey) {
      const rows = await this.prisma.loginDevice.findMany({
        where: { deviceKey: dkey, clientKind, loggedAt: { gte: since } },
        select: { personSno: true },
        distinct: ['personSno'],
      });
      const snos = new Set(rows.map((r) => r.personSno));
      snos.add(sno);
      if (snos.size > maxAccounts) {
        // 这个硬件指纹历史上对应过几个浏览器？
        const owners = await this.prisma.loginDevice.findMany({
          where: { deviceKey: dkey, clientKind },
          select: { deviceId: true },
          distinct: ['deviceId'],
        });
        const others = owners.filter((o) => o.deviceId !== did);
        // 只有一个历史浏览器且不是当前这个 → 同机换浏览器，拦
        // ≥2 个 → 同型号碰撞，放行
        if (others.length === 1 && owners.length === 1) {
          throw new HttpException(
            {
              code: 'device_account_switch',
              message: `这台设备 ${hm}内已经登录过 ${snos.size} 个账号（换了浏览器也认得出来），请用自己的手机登录`,
              details: { windowMin, maxAccounts, accounts: snos.size, via: 'device' },
            },
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
      }
    }

    await this.prisma.loginDevice.create({
      data: {
        deviceId: did ?? '',
        deviceKey: dkey ?? '',
        personSno: sno,
        ip: ip ? ip.slice(0, 64) : null,
        ua: ua ? ua.slice(0, 255) : null,
        clientKind,
      },
    });
  }

  /**
   * 存档设备全量信号。
   *
   * 按 deviceId upsert：同一浏览器反复上报只保留一份最新档案 + 上报次数，
   * 不堆历史（要看历史用 platform_login_device 的登录日志）。
   * profile 原样存 jsonb —— 现在很多字段用不上，但加指纹维度、复盘误判、
   * 判断「两个 deviceKey 是不是同一台机器」时只有原始数据能回答。
   */
  async reportDeviceProfile(
    ctx: { user: { sno: string } },
    input: { deviceId: string; deviceKey: string; profile: Record<string, unknown> },
  ): Promise<{ ok: true }> {
    await this.prisma.deviceProfile.upsert({
      where: { deviceId: input.deviceId },
      create: {
        deviceId: input.deviceId,
        deviceKey: input.deviceKey,
        personSno: ctx.user.sno,
        profile: input.profile as object,
      },
      update: {
        deviceKey: input.deviceKey,
        personSno: ctx.user.sno,
        profile: input.profile as object,
        lastSeen: new Date(),
        reportCount: { increment: 1 },
      },
    });
    return { ok: true };
  }

  /**
   * 拿用户填的账号密码去 Casdoor 的密码模式接口校验。
   *
   * 为什么是 `/api/login` 而不是 OAuth2 的 token 端点：
   *   Casdoor 的 token 端点只吃授权码，密码模式要靠这个专有接口。
   *   返回 `{status:'ok'}` 才算通过；`wrong-password` / `invalid-user` 都算失败。
   *
   * 失败一律返回 false（不抛异常），让调用方统一回「学号或密码错误」，
   * 避免把「Casdoor 里没这个人」和「密码错」区分开泄露账号存在性。
   */
  private async verifyWithCasdoor(sno: string, password: string): Promise<boolean> {
    const issuer = (process.env.CASDOOR_ISSUER ?? '').replace(/\/+$/, '');
    const app = (process.env.CASDOOR_APP_NAME ?? '').trim();
    const org = (process.env.CASDOOR_ORG ?? '').trim();
    if (!issuer || !app || !org) return false; // 没配就纯本地，不影响老部署

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch(`${issuer}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Casdoor 的 /api/login 必须显式给 `type: 'login'`，
        // 否则报 `unknown response type:`（它把空 type 当成 OAuth 的 response_type）。
        // 不要加 autoSignin —— 那会走另一条分支，同样落到这个错。
        body: JSON.stringify({ application: app, organization: org, username: sno, password, type: 'login' }),
        signal: ctrl.signal,
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { status?: string };
      return data.status === 'ok';
    } catch {
      // 网络不通/超时：当作验证失败，但绝不因此放宽本地校验
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Casdoor 验证通过后，把这个人落到本地：
   *   - 已有 local 账号（只是密码不一致）→ 覆盖成 Casdoor 认可的密码
   *   - 还没有 local 账号 → 建一条，密码同样用刚验证过的
   *
   * 只按 `person.sno` 找本站人员，找不到就拒绝：
   *   Casdoor 里有账号 ≠ 本站有这个班的人，没班级归属的号不该被自动放进来。
   */
  private async adoptFromCasdoor(sno: string, password: string) {
    const person = await this.prisma.person.findFirst({ where: { sno } });
    if (!person) {
      throw new UnauthorizedException({
        code: 'no_person',
        message: '本站还没有你的档案，请联系班长开通',
      });
    }
    if (person.status !== 'active') {
      throw new ForbiddenException({
        code: person.status === 'left' ? 'left' : 'inactive',
        message: person.status === 'left' ? '账号已离班，请联系班长' : '账号已停用',
      });
    }
    const passwordHash = await hashPassword(password);
    const existing = await this.prisma.account.findFirst({
      where: { provider: 'local', subject: sno },
    });
    if (existing) {
      // 停用的账号不因 Casdoor 校验通过而被重新启用
      if (existing.disabledAt) {
        throw new UnauthorizedException({ code: 'bad_credentials', message: '学号或密码错误' });
      }
      return this.prisma.account.update({
        where: { id: existing.id },
        data: { passwordHash },
        include: { person: true },
      });
    }
    return this.prisma.account.create({
      data: {
        personId: person.id,
        provider: 'local',
        subject: sno,
        passwordHash,
        // 密码是用户自己在 SSO 那边用的，不是班长发的初始密码，不必强制改
        mustChangePassword: false,
      },
      include: { person: true },
    });
  }

  /**
   * 回源限流：同一学号 5 分钟内最多 6 次。
   * 没有这道闸，`/auth/login` 就成了拿 Casdoor 做密码爆破的免费通道。
   */
  private casdoorBudget(sno: string): boolean {
    const key = `casdoor:sno:${sno}`;
    if (this.casdoorLimiter.exceeded(key, CASDOOR_RULE)) return false;
    this.casdoorLimiter.hit(key, CASDOOR_RULE);
    return true;
  }

  /** SSO 回调专用：已确认身份后直接签发本站令牌（不做口令校验） */
  async loginByAccount(accountId: bigint, personId: bigint, sno: string, ua?: string, ip?: string) {
    return this.tokens.issue(accountId, personId, sno, ua, ip);
  }

  async refresh(refreshToken: string, ua?: string, ip?: string): Promise<TokenPair> {
    const pair = await this.tokens.rotate(refreshToken, ua, ip);
    if (!pair) throw new UnauthorizedException({ code: 'bad_refresh', message: '登录已过期，请重新登录' });
    return pair;
  }

  async logout(refreshToken: string): Promise<void> {
    await this.tokens.revoke(refreshToken);
  }

  /**
   * 改密码。
   *
   * ## 为什么必须顺手吊销其它会话（2026-12-08 补）
   *
   * 改密码的动机通常是「密码可能泄露了」或「手机丢了」。
   * 但改密码本身**不会**让已经签发的 refresh token 失效 ——
   * 那些 token 还能用 30 天。于是出现最荒谬的结果：
   *   小偷手机里的 App 无感登录（refresh 自动换 access），
   *   失主改了密码，**小偷那边照样能用一个月**。
   *
   * 所以这里调 `revokeAllExcept`，只保留调用方自己的那一条会话。
   *
   * ## keepHashes 从哪来
   *
   * 前端把当前的 `refreshToken` 一起发上来（它在 localStorage 里）。
   * 没发（比如只剩 access token）就传空数组 = 全踢 —— 保守更安全，
   * 用户最多重新登录一次，而漏踢的后果是账号被持续盗用。
   */
  async changePassword(
    personId: bigint,
    oldPassword: string,
    newPassword: string,
    keepRefreshToken?: string,
  ) {
    const account = await this.prisma.account.findFirst({ where: { personId, provider: 'local' } });
    if (!account) throw new BadRequestException({ code: 'no_local_account', message: '当前账号不支持密码登录' });
    if (!(await verifyPassword(oldPassword, account.passwordHash))) {
      throw new BadRequestException({ code: 'bad_old_password', message: '原密码不正确' });
    }
    if (newPassword.length < 8) throw new BadRequestException({ code: 'weak_password', message: '新密码至少 8 位' });
    await this.prisma.account.update({
      where: { id: account.id },
      data: { passwordHash: await hashPassword(newPassword), mustChangePassword: false },
    });

    // 同一人可能同时有 local / casdoor 两条 Account（OIDC 会话挂在 casdoor 账号上）。
    // 只踢 local 账号会留下 SSO 那条 refresh 链，改密码等于没踢干净。
    const accounts = await this.prisma.account.findMany({
      where: { personId },
      select: { id: true },
    });
    const keep = keepRefreshToken ? [this.tokens.hashOf(keepRefreshToken)] : [];
    const revoked = await this.tokens.revokeAllExcept(accounts.map((a) => a.id), keep);

    return { ok: true, revokedSessions: revoked };
  }

  /* ---------------------------------------------------------------- App 会话 */

  /**
   * `POST /auth/app-session` —— 用网页侧 accessToken 换一条**独立**会话。
   *
   * ## 为什么不能共用
   *
   * ClassPlus 的 refresh 是**严格轮换**的（`rotate` 每次都把旧 token 置为
   * revoked）。原生后台与网页各拿一份、共用同一条链，谁先刷新谁就把
   * 另一方踢死 —— 表现是「网页用着用着要重新登录」或「App 后台突然收不到通知」。
   *
   * 所以给 App 单开一条：各自轮换，互不干扰。网页登出也不影响 App 后台。
   *
   * ## 为什么不重跑设备风控
   *
   * 调用方此刻**已经登录**（带着有效 accessToken），是同一个人。
   * 再跑一遍 `guardDeviceSwitching` 只会因为「同一台设备上网页 + App
   * 两个 deviceId」而误判成换设备 —— 正是 `clientKind` 要解决的问题，
   * 而这里干脆不需要判。
   */
  async issueAppSession(
    ctx: { user: { id: string; sno: string } },
    input: { platform: 'android' | 'ios' | 'web'; deviceId: string; appVersionCode: number },
    ua?: string,
    ip?: string,
  ) {
    const personId = BigInt(ctx.user.id);
    const local = await this.prisma.account.findFirst({
      where: { provider: 'local', personId },
    });
    let account = local;
    if (local?.disabledAt) {
      // local 账号被明确停用时不能借其它 provider 的账号绕过停用
      account = null;
    } else if (!local) {
      // 只用 OIDC 登录过的用户没有 local Account，但同样应该能换 App 独立会话
      account = await this.prisma.account.findFirst({
        where: { personId, provider: { not: 'local' }, disabledAt: null },
      });
    }
    if (!account || account.disabledAt) {
      throw new ForbiddenException({ code: 'no_account', message: '当前账号不支持 App 登录' });
    }

    /**
     * `ua` 固定成 `classplus-app/<platform>/bg`，**不带版本号**。
     * 版本走 `X-App-Version-Code` —— 若进 UA，`lib/device.ts` 算出的
     * deviceId 会随每次升级变化，设备风控天天误报新设备。
     */
    const pair = await this.tokens.issue(
      account.id,
      account.personId,
      ctx.user.sno,
      `classplus-app/${input.platform}/bg`,
      ip,
    );

    await this.prisma.appDevice.upsert({
      where: { deviceId: input.deviceId },
      create: {
        deviceId: input.deviceId,
        platform: input.platform,
        personSno: ctx.user.sno,
        appVersionCode: input.appVersionCode,
      },
      update: {
        platform: input.platform,
        personSno: ctx.user.sno,
        appVersionCode: input.appVersionCode,
        lastSeenAt: new Date(),
      },
    });

    return {
      ...pair,
      refreshExpiresIn: 30 * 86400,
    };
  }

  /** `POST /auth/app-session/revoke` —— 注销 App 那条会话（不影响网页） */
  async revokeAppSession(refreshToken: string): Promise<{ ok: true }> {
    await this.tokens.revoke(refreshToken);
    return { ok: true };
  }

  /**
   * `POST /auth/sessions/revoke-all` —— 「退出所有设备」。
   *
   * 手机丢了时这是唯一的自救手段：改密码不一定来得及，
   * 而这个操作会立刻让所有 refresh chain 失效（当前这条除外）。
   */
  async revokeAllSessions(
    personId: bigint,
    keepRefreshToken?: string,
  ): Promise<{ ok: true; revokedSessions: number }> {
    const accounts = await this.prisma.account.findMany({
      where: { personId },
      select: { id: true },
    });
    const keep = keepRefreshToken ? [this.tokens.hashOf(keepRefreshToken)] : [];
    const revoked = await this.tokens.revokeAllExcept(accounts.map((a) => a.id), keep);
    return { ok: true, revokedSessions: revoked };
  }

  /** 当前账号的有效会话列表（设置页「登录设备」；含 OIDC 会话） */
  async sessions(personId: bigint) {
    const accounts = await this.prisma.account.findMany({
      where: { personId },
      select: { id: true },
    });
    const rows = await this.tokens.listSessions(accounts.map((a) => a.id));
    return {
      items: rows.map((r) => ({
        id: String(r.id),
        ua: r.ua ?? null,
        ip: r.ip ?? null,
        createdAt: r.createdAt.toISOString(),
        expiresAt: r.expiresAt.toISOString(),
      })),
    };
  }

  async buildContext(personId: bigint, useCache = true): Promise<AuthContext> {
    const key = String(personId);
    const hit = this.cache.get(key);
    if (hit) {
      if (useCache && Date.now() - hit.at < CTX_TTL_MS) return hit.ctx;
      if (Date.now() - hit.at >= CTX_TTL_MS) this.cache.delete(key);
    }

    const person = await this.prisma.person.findUnique({
      where: { id: personId },
      include: {
        memberships: { include: { orgUnit: true } },
        grants: true,
        accounts: { where: { provider: 'local' } },
      },
    });
    if (!person) throw new UnauthorizedException({ code: 'no_person', message: '账号不存在' });

    const now = new Date();
    const liveGrants = person.grants.filter((g) => !g.expiresAt || g.expiresAt > now);
    // 平台角色只在 global 作用域生效；非 global 的同类角色行不能抬成全局管理员
    const platform = liveGrants.some((g) => PLATFORM_ROLES.includes(g.role) && g.scopeType === 'global');

    const bySlug = new Map<string, WorkspaceItem>();
    for (const m of person.memberships) {
      if (
        m.status !== 'active' ||
        m.orgUnit.type !== 'class' ||
        m.orgUnit.status !== 'active' ||
        (m.effectiveTo && m.effectiveTo <= now)
      ) {
        continue;
      }
      const ext = IDENTITY_TO_EXTERNAL[m.role] as ExternalMemberRole;
      bySlug.set(m.orgUnit.code, {
        slug: m.orgUnit.code,
        name: m.orgUnit.name,
        code: m.orgUnit.code,
        role: ext,
        duty: m.duty ?? null,
        canManage: MANAGE_ROLES.includes(ext),
        canOfficer: roleRank(ext) >= roleRank('class_officer'),
        realRole: ext,
      });
    }

    const wanted = new Set(
      liveGrants
        .filter((g) => g.role === 'cross_class_admin' && g.scopeType === 'class')
        .map((g) => g.scopeId),
    );

    /**
     * cross_class_admin 的 grade / college 授权按组织树展开到其下全部在班班级。
     * org_unit.path 是 id 链（如 1/2/4），以授权节点 path + '/' 为前缀即其子树。
     */
    const scoped = liveGrants.filter(
      (g) => g.role === 'cross_class_admin' && (g.scopeType === 'grade' || g.scopeType === 'college'),
    );
    if (scoped.length) {
      const scopeUnits = await this.prisma.orgUnit.findMany({
        where: {
          status: 'active',
          type: { in: ['grade', 'college'] },
          code: { in: [...new Set(scoped.map((g) => g.scopeId))] },
        },
        select: { code: true, path: true },
      });
      const byCode = new Map(scopeUnits.map((u) => [u.code, u]));
      const prefixes = scoped
        .map((g) => byCode.get(g.scopeId)?.path)
        .filter((p): p is string => typeof p === 'string' && p.length > 0);
      if (prefixes.length) {
        const descendants = await this.prisma.orgUnit.findMany({
          where: {
            type: 'class',
            status: 'active',
            OR: prefixes.map((p) => ({ path: { startsWith: `${p}/` } })),
          },
          select: { code: true },
        });
        for (const c of descendants) wanted.add(c.code);
      }
    }
    if (platform || wanted.size) {
      const classes = await this.prisma.orgUnit.findMany({
        where: {
          type: 'class',
          status: 'active',
          ...(platform ? {} : { code: { in: [...wanted] } }),
        },
        orderBy: { code: 'asc' },
      });
      for (const c of classes) {
        if (bySlug.has(c.code)) continue;
        const role = platform ? 'platform_admin' : 'cross_class_admin';
        bySlug.set(c.code, {
          slug: c.code,
          name: c.name,
          code: c.code,
          role: role as ExternalMemberRole,
          duty: null,
          canManage: true,
          canOfficer: true,
          realRole: role as ExternalMemberRole,
        });
      }
    }

    const workspaces = [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
    const local = person.accounts[0];
    const ctx: AuthContext = {
      user: {
        id: String(person.id),
        sno: person.sno,
        name: person.name,
        status: person.status,
        mustChangePassword: local?.mustChangePassword ?? false,
      },
      workspaces,
      platform,
      grants: liveGrants.map((g) => ({ role: g.role, scopeType: g.scopeType, scopeId: g.scopeId })),
    };
    this.setCachedContext(key, ctx);
    return ctx;
  }

  /**
   * access token 校验：JWT 的 `sub` 是 personId，`aid` 是签发时的 Account。
   * Account 被停用或已不属于该 person 时立即拒绝（不再等 15 分钟过期）。
   */
  async isAccessAccountValid(personId: bigint, accountId: bigint): Promise<boolean> {
    if (personId <= 0n || accountId <= 0n) return false;
    const account = await this.prisma.account.findUnique({
      where: { id: accountId },
      select: { personId: true, disabledAt: true },
    });
    return Boolean(account && account.personId === personId && !account.disabledAt);
  }

  private setCachedContext(key: string, ctx: AuthContext) {
    const now = Date.now();
    if (this.cache.size >= MAX_CTX_CACHE && !this.cache.has(key)) {
      for (const [k, entry] of this.cache) {
        if (now - entry.at >= CTX_TTL_MS) this.cache.delete(k);
      }
      if (this.cache.size >= MAX_CTX_CACHE) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
    }
    this.cache.set(key, { at: now, ctx });
  }

  invalidate(personId: bigint | string) {
    const key = String(personId);
    this.cache.delete(key);
    if (this.redis?.enabled) {
      void this.redis.publish('cp:auth:invalidate', key);
    }
  }

  /** 工作区权限判定：返回该工作区角色，非成员返回 null */
  async workspaceRole(personId: bigint, slug: string): Promise<string | null> {
    const ctx = await this.buildContext(personId);
    const ws = ctx.workspaces.find((w) => w.slug === slug);
    return ws ? normalizeRole(ws.role) : null;
  }
}
