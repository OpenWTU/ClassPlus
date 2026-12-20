import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';

interface PrismaLikeError {
  code?: unknown;
  name?: unknown;
  message?: unknown;
}

function mapPrismaError(err: unknown): { status: number; code: string; message: string } | null {
  if (!err || typeof err !== 'object') return null;
  const candidate = err as PrismaLikeError;
  if (candidate.name !== 'PrismaClientKnownRequestError' || typeof candidate.code !== 'string') {
    return null;
  }
  switch (candidate.code) {
    case 'P2002':
      return { status: 409, code: 'conflict', message: '记录已存在，请勿重复提交' };
    case 'P2025':
      return { status: 404, code: 'not_found', message: '目标记录不存在或已被删除' };
    case 'P2003':
      return { status: 400, code: 'invalid_reference', message: '关联对象不存在或无效' };
    default:
      return null;
  }
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  catch(exception: unknown, host: ArgumentsHost) {
    // 非 HTTP 上下文（如 WebSocket）不能调用 switchToHttp().getResponse()，避免二次崩溃
    if (host.getType() !== 'http') {
      const err = exception as Error;
      this.logger.error(`[${host.getType()}] ${err?.message ?? String(exception)}`, err?.stack);
      return;
    }

    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    if (!res || res.headersSent) return;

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
       * 只记必要字段（路径、code、学号、IP），不记请求体 —— 登录请求体里是明文口令。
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

      res
        .status(status)
        .json({ statusCode: status, code, message, details: (payload as Record<string, unknown>)?.details });
      return;
    }

    const mapped = mapPrismaError(exception);
    if (mapped) {
      res.status(mapped.status).json({ statusCode: mapped.status, code: mapped.code, message: mapped.message });
      return;
    }

    const err = exception as Error;
    this.logger.error(err?.message, err?.stack);
    res.status(500).json({ statusCode: 500, code: 'internal_error', message: '服务器内部错误' });
  }
}

function httpCode(status: number): string {
  return (
    {
      400: 'bad_request',
      401: 'unauthorized',
      403: 'forbidden',
      404: 'not_found',
      409: 'conflict',
      422: 'unprocessable',
      429: 'too_many_requests',
    } as Record<number, string>
  )[status] ?? 'error';
}
