import { Body, Controller, Get, Ip, Post, Req, Headers, HttpCode, BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { ZodPipe } from '../common/zod.pipe';
import {
  loginSchema,
  changePasswordSchema,
  appSessionBodySchema,
  type LoginInput,
  type AppSessionBody,
} from '@classplus/shared';
import { AuthService } from './auth.service';
import { Ctx, Public } from '../common/auth.decorators';
import { RateLimiter } from '../common/rate-limit';
import { sha256 } from '../common/crypto';
import type { AuthContext } from '@classplus/shared';

/** refresh 限流：IP 维度防扫，token 维度防旧 token 重放打爆数据库 */
const REFRESH_IP_RULE = { windowMs: 60_000, max: 120 };
const REFRESH_TOKEN_RULE = { windowMs: 5 * 60_000, max: 20 };

@Controller('auth')
export class AuthController {
  private readonly refreshLimiter = new RateLimiter();

  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  login(
    @Body(new ZodPipe(loginSchema)) body: LoginInput,
    @Headers('user-agent') ua?: string,
    @Ip() ip?: string,
  ) {
    return this.auth.login(body.sno, body.password, ua, ip, body.deviceId, body.deviceKey);
  }

  /**
   * POST /auth/device-profile —— 登录后异步上报设备全量信号。
   * 独立于登录：采集有异步项（电池/存储/媒体设备），不拖慢登录。
   */
  @Post('device-profile')
  @HttpCode(200)
  reportDevice(
    @Ctx() ctx: AuthContext,
    @Body()
    body: { deviceId?: string; deviceKey?: string; profile?: Record<string, unknown> },
  ) {
    const deviceId = typeof body?.deviceId === 'string' ? body.deviceId.trim() : '';
    const deviceKey = typeof body?.deviceKey === 'string' ? body.deviceKey.trim() : '';
    if (!/^[a-f0-9]{16,64}$/.test(deviceId) || !/^[a-f0-9]{16,64}$/.test(deviceKey)) {
      throw new BadRequestException({ code: 'bad_device_id', message: '设备标识格式不正确' });
    }
    return this.auth.reportDeviceProfile(ctx, {
      deviceId,
      deviceKey,
      profile: body.profile ?? {},
    });
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  refresh(
    @Body() body: { refreshToken?: unknown },
    @Headers('user-agent') ua?: string,
    @Ip() ip?: string,
  ) {
    const token = body?.refreshToken;
    // 非字符串（对象/数字/数组）直接 400；否则 sha256 会抛 TypeError 变成 500
    if (token !== undefined && typeof token !== 'string') {
      throw new BadRequestException({ code: 'validation_failed', message: 'refreshToken 必须是字符串' });
    }
    const raw = token ?? '';
    const ipKey = `refresh:ip:${ip ?? 'unknown'}`;
    const tokenKey = `refresh:tok:${sha256(raw).slice(0, 32)}`;
    if (
      this.refreshLimiter.exceeded(ipKey, REFRESH_IP_RULE) ||
      this.refreshLimiter.exceeded(tokenKey, REFRESH_TOKEN_RULE)
    ) {
      throw new HttpException(
        { code: 'too_many_requests', message: '刷新过于频繁，请稍后再试' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.refreshLimiter.hit(ipKey, REFRESH_IP_RULE);
    this.refreshLimiter.hit(tokenKey, REFRESH_TOKEN_RULE);
    return this.auth.refresh(raw, ua, ip);
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Body() body: { refreshToken?: unknown }) {
    if (typeof body?.refreshToken === 'string' && body.refreshToken) {
      await this.auth.logout(body.refreshToken);
    }
    return { ok: true };
  }

  @Get('me')
  me(@Ctx() ctx: AuthContext) {
    return ctx;
  }

  @Post('password')
  @HttpCode(200)
  async password(
    @Ctx() ctx: AuthContext,
    @Body(new ZodPipe(changePasswordSchema))
    body: { oldPassword: string; newPassword: string; refreshToken?: string },
  ) {
    /**
     * 把当前 refreshToken 一起传下去：改完密码只保留这一条会话，
     * 其它设备的 refresh chain 全部作废（丢手机时这是第一道自救）。
     * 前端没传就全踢 —— 保守比漏踢安全，代价只是自己重登一次。
     */
    const r = await this.auth.changePassword(
      BigInt(ctx.user.id),
      body.oldPassword,
      body.newPassword,
      body.refreshToken,
    );
    this.auth.invalidate(ctx.user.id);
    return r;
  }

  /* ------------------------------------------------------------ App 会话 */

  /**
   * POST /auth/app-session —— 网页侧 accessToken 换一条独立会话。
   *
   * 需要登录态（`@Public` 不加）：调用方必须已经通过网页登录。
   * 返回的 refreshToken 由原生存进 EncryptedSharedPreferences，
   * 后台轮询时自己轮换 —— 与网页那条链完全独立。
   */
  @Post('app-session')
  @HttpCode(200)
  appSession(
    @Ctx() ctx: AuthContext,
    @Body(new ZodPipe(appSessionBodySchema)) body: AppSessionBody,
    @Headers('user-agent') ua?: string,
    @Ip() ip?: string,
  ) {
    return this.auth.issueAppSession(ctx, body, ua, ip);
  }

  /** POST /auth/app-session/revoke —— 注销 App 那条会话（不影响网页） */
  @Public()
  @Post('app-session/revoke')
  @HttpCode(200)
  appSessionRevoke(@Body() body: { refreshToken?: unknown }) {
    if (typeof body?.refreshToken !== 'string' || !body.refreshToken) return { ok: true };
    return this.auth.revokeAppSession(body.refreshToken);
  }

  /**
   * POST /auth/sessions/revoke-all —— 退出所有设备。
   *
   * 请求体可选带 `refreshToken`：带上就保留当前这条，
   * 不带就全踢（用户得重新登录）。
   */
  @Post('sessions/revoke-all')
  @HttpCode(200)
  revokeAll(@Ctx() ctx: AuthContext, @Body() body: { refreshToken?: unknown }) {
    const keep = typeof body?.refreshToken === 'string' ? body.refreshToken : undefined;
    return this.auth.revokeAllSessions(BigInt(ctx.user.id), keep);
  }

  /** GET /auth/sessions —— 当前账号的有效会话（设置页「登录设备」） */
  @Get('sessions')
  sessions(@Ctx() ctx: AuthContext) {
    return this.auth.sessions(BigInt(ctx.user.id));
  }
}
