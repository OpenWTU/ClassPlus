import { BadRequestException, Controller, ForbiddenException, Get, Logger, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../common/auth.decorators';
import { OidcService } from './oidc.service';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Casdoor 第三方登录（ADR-07：NestJS 内置认证为主，Casdoor 作为第三方登入渠道）。
 *
 *   GET /api/auth/oidc/authorize  → 302 到 Casdoor 授权页
 *   GET /api/auth/oidc/callback   → 换 token、绑定账号、签发本站会话，再 302 回前端
 *
 * 回调把 token 放在 URL **fragment**（#）里回前端：fragment 不会发给服务器、
 * 不落 Nginx access log，前端读一次即存 localStorage 并清掉。
 */
@Controller('auth/oidc')
export class OidcController {
  /** 把 state 与发起登录的浏览器绑定，防止登录 CSRF（拿自己的 state 强登别人浏览器） */
  private static readonly TX_COOKIE = 'classplus_oidc_tx';
  private static readonly TX_PATH = '/api/auth/oidc';

  private readonly logger = new Logger('OidcController');

  constructor(
    private readonly oidc: OidcService,
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  private get webBase(): string {
    return (process.env.WEB_BASE_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
  }

  /** 前端据此决定是否显示「Casdoor 登录」按钮 */
  @Public()
  @Get('status')
  status() {
    return {
      enabled: this.oidc.enabled,
      provider: this.oidc.enabled ? 'casdoor' : null,
      issuer: this.oidc.enabled ? (process.env.CASDOOR_ISSUER ?? null) : null,
    };
  }

  @Public()
  @Get('authorize')
  authorize(
    @Query('returnTo') returnTo: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { url, state } = this.oidc.buildAuthorizeUrl(returnTo || '/');
    res.cookie(OidcController.TX_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      path: OidcController.TX_PATH,
      maxAge: 10 * 60 * 1000,
    });
    res.redirect(302, url);
  }

  @Public()
  @Get('callback')
  async callback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!code || !state) throw new BadRequestException({ code: 'missing_code', message: '缺少授权参数' });

    const tx = readCookie(req.headers.cookie, OidcController.TX_COOKIE);
    if (!tx || tx !== state) {
      throw new BadRequestException({ code: 'bad_state', message: '登录会话已过期，请重新发起登录' });
    }
    res.clearCookie(OidcController.TX_COOKIE, { path: OidcController.TX_PATH });

    const ident = await this.oidc.exchange(code, state);

    // 1) 已有绑定
    let account = await this.prisma.account.findFirst({
      where: { provider: 'casdoor', subject: ident.subject },
      include: { person: true },
    });

    // 2) 没绑定：用学号匹配 Person 并自动建绑定
    if (!account) {
      const sno = ident.username;
      const person = sno
        ? await this.prisma.person.findUnique({ where: { sno } })
        : null;
      if (!person) {
        this.logger.warn(`SSO 登录无法匹配学号：subject=${ident.subject} username=${ident.username}`);
        await this.prisma.auditLog.create({
          data: {
            actorSno: ident.username || 'sso',
            action: 'auth.sso_unmatched',
            targetType: 'account',
            targetId: ident.subject,
            after: { username: ident.username, displayName: ident.displayName },
          },
        }).catch(() => undefined);
        return res.redirect(302, `${this.webBase}/login#sso_error=${encodeURIComponent('该 Casdoor 账号未关联班级成员，请联系班长')}`);
      }
      if (person.status !== 'active') {
        return res.redirect(302, `${this.webBase}/login#sso_error=${encodeURIComponent('账号状态异常（休学/离班），请联系班长')}`);
      }
      account = await this.prisma.account.upsert({
        where: { provider_subject: { provider: 'casdoor', subject: ident.subject } },
        create: {
          personId: person.id,
          provider: 'casdoor',
          subject: ident.subject,
          mustChangePassword: false,
        },
        update: {},
        include: { person: true },
      });
      await this.prisma.auditLog.create({
        data: {
          actorSno: person.sno,
          action: 'auth.sso_bind',
          targetType: 'account',
          targetId: ident.subject,
          after: { provider: 'casdoor', username: ident.username },
        },
      }).catch(() => undefined);
    }

    if (account.disabledAt || account.person.status !== 'active') {
      return res.redirect(302, `${this.webBase}/login#sso_error=${encodeURIComponent('账号已停用')}`);
    }

    // 3) 签发本站会话
    await this.prisma.account.update({ where: { id: account.id }, data: { lastLoginAt: new Date() } });
    const pair = await this.auth.loginByAccount(account.id, account.personId, account.person.sno);
    this.auth.invalidate(account.personId);

    const frag = new URLSearchParams({
      access: pair.accessToken,
      refresh: pair.refreshToken,
      sso: '1',
    });
    const dest = `${this.webBase}/login#${frag.toString()}`;
    res.redirect(302, dest);
  }
}


/** 读取单个 cookie（不引 cookie-parser；这里只需要一个无特殊字符的 state） */
function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    const raw = part.slice(idx + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return undefined;
    }
  }
  return undefined;
}
