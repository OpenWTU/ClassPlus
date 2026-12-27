import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { randomToken, sha256 } from '../common/crypto';
import { isRecentRotationGrace, shouldRevokeFamilyOnReplay } from './token.policy';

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

  async issue(
    accountId: bigint,
    personId: bigint,
    sno: string,
    ua?: string,
    ip?: string,
    /** 轮换时传上一条链的家族 ID；新登录不传则开新家族 */
    familyId?: string,
  ): Promise<TokenPair> {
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
        familyId: familyId || randomToken(16),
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
     * 已吊销的 refresh 再次出现：
     *  - 刚轮换的 10 秒宽限期内（并发/网络重试）只拒绝本次请求，不吊销家族；
     *  - 超过宽限期的 Rotated 重放 = 被盗/旧客户端重放 → 只吊销**同一条家族链**；
     *  - 登出/全踢导致的吊销不牵连任何其它登录。
     *
     * 不能像旧实现那样直接 revokeAllForPerson：旧客户端（原生后台、另一个标签页）
     * 拿几个月前的死 refresh 重放一次，会把用户刚密码登录的网页会话和 SSO 会话
     * 全部连坐踢下线。
     */
    if (session.revokedAt) {
      if (isRecentRotationGrace(session.revokedAt, session.revokedReason)) return null;
      if (shouldRevokeFamilyOnReplay(session.revokedAt, session.revokedReason)) {
        await this.revokeFamily(session.familyId);
      }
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
     * 只吊销**它所属的轮换家族**（见 revokeFamily），攻击者手上的同链
     * 后代随之失效；同一人的其它登录（密码网页 / SSO / 原生后台）不受牵连。
     * 10 秒宽限期内的并发重试只拒绝本次请求、不吊销家族。
     */
    // 兼容旧数据：没有家族的会话在第一次成功轮换时补上家族
    const familyId = session.familyId ?? `legacy-${session.id}`;
    const claimed = await this.prisma.session.updateMany({
      where: { id: session.id, revokedAt: null, expiresAt: { gt: new Date() } },
      data: {
        revokedAt: new Date(),
        revokedReason: 'rotated',
        ...(session.familyId ? {} : { familyId }),
      },
    });
    if (claimed.count !== 1) {
      // 并发抢输：可能是刚轮换成功的极短窗口，或这条家族已被吊销
      const fresh = await this.prisma.session.findUnique({
        where: { id: session.id },
        select: { familyId: true, revokedAt: true, revokedReason: true },
      });
      if (fresh && !isRecentRotationGrace(fresh.revokedAt, fresh.revokedReason)) {
        if (shouldRevokeFamilyOnReplay(fresh.revokedAt, fresh.revokedReason)) {
          await this.revokeFamily(fresh.familyId);
        }
      }
      return null;
    }
    return this.issue(
      session.accountId,
      session.account.personId,
      session.account.person.sno,
      ua,
      ip,
      familyId,
    );
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.prisma.session
      .updateMany({
        where: { refreshTokenHash: sha256(refreshToken) },
        data: { revokedAt: new Date(), revokedReason: 'logout' },
      })
      .catch(() => undefined);
  }

  /**
   * 只吊销一条 refresh 轮换家族（从某次登录/接管开始派生出的所有后代）。
   *
   * 与旧 `revokeAllForPerson` 的关键区别：
   *   · 同一人的密码网页登录、统一登录、原生后台各是独立家族；
   *   · 一条旧客户端链被重放，只影响它自己的家族，
   *     不会连坐把刚发生的密码登录/SSO 一起踢下线。
   */
  async revokeFamily(familyId: string | null | undefined): Promise<void> {
    if (!familyId) return;
    await this.prisma.session.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'reuse' },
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
      data: { revokedAt: new Date(), revokedReason: 'revoke_all' },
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
