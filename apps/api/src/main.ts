import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe, Logger } from '@nestjs/common';
import { WsAdapter } from '@nestjs/platform-ws';
import type { Request, Response, NextFunction } from 'express';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import {
  buildSecurityHeaders,
  parseForbidNonWhitelisted,
  parseTrustProxy,
} from './common/http-security';

function parseCorsOrigins(raw: string | undefined): string[] {
  return (raw || 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

/**
 * 基础 HTTP 安全响应头（不依赖外部 helmet 包，零额外依赖）。
 * 与 Nginx 层安全头互补：即使 API 被直连或测试环境无 Nginx，仍保持纵深防御。
 */
const SECURITY_HEADERS = buildSecurityHeaders(process.env.NODE_ENV === 'production');

function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(key, value);
  }
  next();
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });

  app.disable('x-powered-by');
  app.use(securityHeaders);

  /**
   * 生产环境由本机 nginx 反代（/api/ → 127.0.0.1:3000）。
   * 不信任代理头时 Express 的 req.ip 恒为 127.0.0.1：登录 IP 限流会把所有人
   * 当成同一来源，任意 40 次失败就能让全站无法登录；审计里的客户端 IP 也全错。
   * 只信任回环地址上的这一跳，客户端自己伪造的 X-Forwarded-For 不会生效。
   */
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: parseForbidNonWhitelisted(process.env.FORBID_NON_WHITELISTED),
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableCors({
    origin: parseCorsOrigins(process.env.CORS_ORIGIN),
    credentials: true,
  });
  /**
   * WebSocket 适配器（实时通知，路径 `/ws`）。
   *
   * 用 `@nestjs/platform-ws`（底层是 `ws`）而不是 socket.io：
   * 我们只需要"服务端单向下发一条小消息"，socket.io 自带的
   * 房间/回退/长轮询这一整套用不上，还会多一个 ~200KB 的客户端依赖。
   *
   * 注意 `setGlobalPrefix('api')` **不影响** WS 路径 ——
   * 网关的 `path` 是相对根路径的，所以对外就是 `/ws`，
   * 与 nginx 里预留的 `location = /ws` 对得上。
   */
  app.useWebSocketAdapter(new WsAdapter(app));
  app.enableShutdownHooks();

  const port = Number(process.env.PORT || 3000);
  await app.listen(port, '0.0.0.0');
  new Logger('Bootstrap').log(`ClassPlus API 已启动 http://127.0.0.1:${port}/api`);
}

void bootstrap();
