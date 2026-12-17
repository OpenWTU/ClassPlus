import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      const message =
        typeof payload === 'string'
          ? payload
          : ((payload as Record<string, unknown>).message as string) ?? exception.message;
      const code = (payload as Record<string, unknown>)?.code ?? httpCode(status);

      /**
       * 认证/权限失败必须留痕（安全审查 M5）。
       *
       * 原来 `HttpException` 分支**一行日志都不打** —— 401/403 直接
       * return。后果是：配合"登录无限流"，口令爆破在现场完全不可见；
       * "某个账号被连续 403"这类入侵信号也无法取证。
       *
       * 只记必要字段（路径、code、学号、IP），不记请求体 ——
       * 登录请求体里是明文口令。
       */
      if (status === 401 || status === 403 || status === 429) {
        try {
          const req = ctx.getRequest<{
            method?: string;
            path?: string;
            ip?: string;
            auth?: { user?: { sno?: string } };
          }>();
          this.logger.warn(
            `auth-fail ${status} ${code} ${req?.method ?? '-'} ${req?.path ?? '-'} ` +
              `sno=${req?.auth?.user?.sno ?? '-'} ip=${req?.ip ?? '-'}`,
          );
        } catch {
          // 记日志失败绝不影响响应
        }
      } else if (status >= 500) {
        this.logger.error(`${status} ${code}: ${message}`);
      }

      res.status(status).json({ statusCode: status, code, message, details: (payload as Record<string, unknown>)?.details });
      return;
    }
    const err = exception as Error;
    this.logger.error(err?.message, err?.stack);
    res.status(500).json({ statusCode: 500, code: 'internal_error', message: '服务器内部错误' });
  }
}

function httpCode(status: number): string {
  return (
    { 400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 422: 'unprocessable', 429: 'too_many_requests' } as Record<number, string>
  )[status] ?? 'error';
}
