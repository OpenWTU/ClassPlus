import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { randomToken, sha256 } from '../common/crypto';

const ACCESS_TTL = '15m';
const REFRESH_DAYS = 30;

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async issue(accountId: bigint, personId: bigint, sno: string, ua?: string, ip?: string): Promise<TokenPair> {
    const accessToken = await this.jwt.signAsync(
      { sub: String(personId), sno, aid: String(accountId) },
      { expiresIn: ACCESS_TTL },
    );
    const refreshToken = randomToken(32);
    const expiresAt = new Date(Date.now() + REFRESH_DAYS * 86400_000);
    await this.prisma.session.create({
      data: {
        accountId,
        refreshTokenHash: sha256(refreshToken),
        ua: ua?.slice(0, 255),
        ip: ip?.slice(0, 64),
        expiresAt,
      },
    });
    return { accessToken, refreshToken, expiresIn: 900 };
  }

  /** 轮换：旧 refresh 立即吊销，发新的一对 */
  async rotate(refreshToken: string, ua?: string, ip?: string): Promise<TokenPair | null> {
    const hash = sha256(refreshToken);
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: hash },
      include: { account: { include: { person: true } } },
    });
    if (!session || session.expiresAt <= new Date()) return null;
    /**
     * 已吊销的 refresh 再次出现，是顺序重放（不是并发抢写）。
     *
     * 不能在这里直接返回 null：那样下面 `claimed.count !== 1` 的分支只在
     * 两个请求同时读到 `revokedAt = null` 的极窄竞态里才会命中，攻击者拿着
     * 上一轮 token 顺序重放时，账号里其他仍活跃的会话永远不会被吊销。
     * 按轮换的 reuse detection 语义，重放即吊销该账号所有活跃会话。
     */
    if (session.revokedAt) {
      await this.revokeAllForPerson(session.account.personId);
      return null;
    }
    if (session.account.disabledAt) return null;
    // 离班/休学与登录、JWT 守卫同口径：不再为失效身份续签
    if (session.account.person.status !== 'active') return null;

    /**
     * 条件写入 + 计数判定，堵住 TOCTOU 竞态（2026-12-09 安全审查 H2）。
     *
     * ## 原来的问题
     *
     * `findUnique` 之后无条件 `update` —— 同一个 refresh token 两路并发
     * 都能通过 `revokedAt` 检查，各自签发一条新会话。
     * 于是"严格轮换"实际不成立：拿到一次 refresh 的攻击者可以持续与
     * 受害者并行刷新，两条链互不影响，受害者永远感知不到
     * （改密码那条"踢掉小偷"的论证也因此被击穿）。
     *
     * ## 现在
     *
     * 用 `updateMany` 带上 `revokedAt: null` 作为条件，靠 `count` 判定
     * "是不是我把它作废的"。只有真正抢到的那一次返回 1，其余返回 0 → 拒绝。
     * 这比 `SELECT ... FOR UPDATE` 少一次往返，效果相同。
     *
     * 顺带：命中"已被别人用掉"时说明这条 token 被重放了。
     * 此时把**该账号所有活跃会话**一并吊销 —— 用户会被要求重新登录，
     * 而攻击者手上的链也一起失效。这是轮换机制该有的 reuse detection。
     */
    const claimed = await this.prisma.session.updateMany({
      where: { id: session.id, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { revokedAt: new Date() },
    });
    if (claimed.count !== 1) {
      // 重放：保守起见把该账号的活跃会话全杀，让双方都必须重新登录
      await this.revokeAllForPerson(session.account.personId);
      return null;
    }
    return this.issue(
      session.accountId,
      session.account.personId,
      session.account.person.sno,
      ua,
      ip,
    );
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.prisma.session
      .updateMany({ where: { refreshTokenHash: sha256(refreshToken) }, data: { revokedAt: new Date() } })
      .catch(() => undefined);
  }

  /**
   * 吊销这个人的**全部**账号会话。
   *
   * 同一个人可能同时有 local / casdoor 两条 Account（见 AuthService.changePassword）。
   * 重放检测只杀当前 account 会留下另一条 refresh 链，与改密码/退出所有设备的口径不一致。
   */
  async revokeAllForPerson(personId: bigint): Promise<void> {
    const accounts = await this.prisma.account.findMany({
      where: { personId },
      select: { id: true },
    });
    if (accounts.length === 0) return;
    await this.prisma.session.updateMany({
      where: { accountId: { in: accounts.map((a) => a.id) }, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /**
   * 吊销该账号的**其他**会话，保留指定的一条。
   *
   * ## 为什么需要"保留当前"
   *
   * 改密码后应当把别处的登录全部踢掉（手机丢了/密码被人知道了）。
   * 但如果无差别 `revokeAll`，用户改完密码**自己也被踢了** ——
   * 立刻跳登录页，体验上像"改密码把账号弄坏了"。
   *
   * ## 为什么按 `refreshTokenHash` 认"当前"
   *
   * 服务端没有"当前会话 id"的概念（access token 是无状态的 JWT，
   * 里面只有 personId 没有 sessionId）。而改密码的请求本身
   * 常常带不上 refreshToken（前端只在刷新时才用它）。
   * 所以这里收的是**要保留的 hash 列表**，调用方按自己知道的信息传：
   *   · 网页：知道自己的 refreshToken → 传它的 hash
   *   · 只有 access：传空数组 = 全踢（保守，见 changePassword 的注释）
   */
  async revokeAllExcept(accountIds: bigint | bigint[], keepTokenHashes: string[]): Promise<number> {
    const ids = (Array.isArray(accountIds) ? accountIds : [accountIds]).filter((id) => id > 0n);
    if (ids.length === 0) return 0;
    const keep = keepTokenHashes.filter((h) => !!h);
    const { count } = await this.prisma.session.updateMany({
      where: {
        accountId: { in: ids },
        revokedAt: null,
        ...(keep.length > 0 ? { refreshTokenHash: { notIn: keep } } : {}),
      },
      data: { revokedAt: new Date() },
    });
    return count;
  }

  /** 把明文 refresh token 换成它入库时的哈希（供 `revokeAllExcept` 用） */
  hashOf(refreshToken: string): string {
    return sha256(refreshToken);
  }

  /** 列出账号（可多个：同一人可能有 local / casdoor 两条 Account）当前还有效的会话 */
  async listSessions(accountIds: bigint | bigint[]) {
    const ids = (Array.isArray(accountIds) ? accountIds : [accountIds]).filter((id) => id > 0n);
    if (ids.length === 0) return [];
    return this.prisma.session.findMany({
      where: { accountId: { in: ids }, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, ua: true, ip: true, createdAt: true, expiresAt: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }
}
