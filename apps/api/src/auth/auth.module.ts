import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { OidcController } from './oidc.controller';
import { OidcService } from './oidc.service';
import { TokenService } from './token.service';
import { SessionRetention } from './auth.retention';

/**
 * JWT 密钥：**没有兜底值**。
 *
 * ## 为什么必须 fail-fast（2026-12-09 安全审查 C1）
 *
 * 原来写的是 `process.env.JWT_SECRET || 'classplus-dev-secret-change-me'`。
 * 那个常量的危险性在于它同时满足三个条件：
 *
 *   1. 写在源码里 → 读过仓库的人都知道
 *   2. 缺配置时**不报错**，进程照常启动
 *   3. `JwtAuthGuard` 只信 `payload.sub`，不查会话表
 *
 * 三条叠加 = 任何人拿这个公开常量签一个 `{sub: "1"}` 就是 `personId=1`
 * （通常是第一个管理员），完全绕过登录。
 *
 * 生产环境目前配了 64 字符随机密钥，没有被利用。但只要哪天部署漏配，
 * 它就会**静默**退化成那个公开值 —— 这类"沉默的降级"是最不该留的。
 *
 * 所以这里直接读 `process.env.JWT_SECRET`，缺失就让模块加载失败，
 * 由 `main.ts` 的启动断言给出可读的错误信息。
 */
const JWT_SECRET = process.env.JWT_SECRET ?? '';
if (!JWT_SECRET) {
  throw new Error(
    'JWT_SECRET 未配置。拒绝启动 —— 缺少密钥会让任何持有公开兜底值的人伪造任意身份。',
  );
}

@Global()
@Module({
  imports: [
    JwtModule.register({
      secret: JWT_SECRET,
      signOptions: { issuer: 'classplus', algorithm: 'HS256' },
    }),
  ],
  controllers: [AuthController, OidcController],
  // SessionRetention：会话表过期清理（@Cron 每日 04:40）
  providers: [AuthService, TokenService, OidcService, SessionRetention],
  exports: [AuthService, TokenService, OidcService, JwtModule],
})
export class AuthModule {}
