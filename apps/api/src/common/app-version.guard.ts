import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { APP_API_HEADER, APP_API_MIN } from '@classplus/shared';
import type { Request, Response } from 'express';

/**
 * 客户端契约版本闸门（HTTP 426）。
 *
 * ## 它解决什么问题
 *
 * App 装出去就收不回来。如果某次改动**删了字段**或**改了字段类型**，
 * 老客户端拿到看不懂的响应后不会报错，而是静默错乱 —— 比如
 * 「签到成功了但界面显示未签到」，用户会反复点，产生脏数据。
 *
 * 这比"提示用户更新"糟得多。所以宁可**明确拒绝**（426 + 明确文案），
 * 让客户端能显示"请更新后使用"，也不要让它带着错误数据继续跑。
 *
 * ## 为什么用 header 不用 UA
 *
 * `lib/device.ts` 的 `deviceId` 把 UA 哈希进去了。版号进 UA 等于
 * 每次升级都换 deviceId → 设备风控天天误报"新设备登录"。
 * 所以版本走独立 header（`X-App-Api` / `X-App-Version-Code`），UA 永远不带版号。
 *
 * ## 为什么只对"带了 header 的请求"生效
 *
 * 网页端不带这个 header。如果强制要求，会把整个网页站打死。
 * 只有 App 会带 —— 它带了就说明它认这套契约，那就要按契约校验。
 *
 * ## 白名单
 *
 * 这几个端点在"版本过低"时也必须能访问，否则客户端连"该怎么更新"
 * 都问不到：
 *   · `/health` —— 存活探测
 *   · `/auth/*` —— 登录（不登录就没法更新到新版本后再登录）
 *   · `/app/config` —— 遥控开关，客户端靠它知道自己该更新
 *   · `/app/release/*` —— 版本清单，同上
 *   · `/app/log` —— 上报（客户端可能正是来报"我版本太低"的）
 */
@Injectable()
export class AppVersionGuard implements CanActivate {
  /** 版本过低也必须放行的路径前缀 */
  private static readonly WHITELIST = [
    '/api/health',
    '/api/auth',
    '/api/app/config',
    '/api/app/release',
    '/api/app/log',
  ];

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();

    const raw = req.headers[APP_API_HEADER];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (!value) return true; // 网页端 / curl：不校验

    const api = Number(value);
    if (!Number.isFinite(api)) return true; // 乱填的不拦，交给具体接口校验

    if (api >= APP_API_MIN) return true;

    // 白名单：让它能问"我该怎么更新"
    const path = req.originalUrl.split('?')[0] ?? req.url;
    if (AppVersionGuard.WHITELIST.some((p) => path.startsWith(p))) return true;

    /**
     * 426 Upgrade Required 是 HTTP 里语义最贴的状态码
     * （"客户端必须升级协议才能继续"），比 400/403 都准确。
     *
     * 注意：`HttpStatus` 枚举里**没有** `UPGRADE_REQUIRED`（Nest 只列了常用码），
     * 所以这里直接用数值 426 并注明，别改成 `HttpStatus.UPGRADE_REQUIRED`
     * —— 那会编译不过。
     */
    res.setHeader('X-App-Api-Required', String(APP_API_MIN));
    throw new HttpException(
      {
        code: 'client_too_old',
        message: '当前 App 版本过旧，请更新后再使用',
        details: { required: APP_API_MIN, actual: api },
      },
      426,
    );
  }
}
