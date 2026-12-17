import { z } from 'zod';

/**
 * Web Push 端点必须是浏览器厂商的推送网关：
 * 服务端会对这里提交的 endpoint 发起真正的 HTTPS 请求，任意 URL 会变成
 * 「登录用户可控的出站请求」（SSRF）。只放行标准 Push API 使用的网关。
 */
const PUSH_ENDPOINT_HOSTS = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
]);
const PUSH_ENDPOINT_HOST_SUFFIXES = ['.push.services.mozilla.com'];
/**
 * WNS 只接受 `wns<数字>-<区域>.notify.windows.com` 这一层子域（Edge 订阅实际形状），
 * 不再用宽泛的 `.notify.windows.com` 后缀，避免任意多级子域被信任。
 */
const WNS_HOST_RE = /^wns\d+-[a-z0-9-]+\.notify\.windows\.com$/i;

export function isKnownPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    // 标准 Web Push 网关只走 443；显式非默认端口意味着发往同主机上的任意服务。
    if (url.port !== '') return false;
    return (
      PUSH_ENDPOINT_HOSTS.has(url.hostname) ||
      PUSH_ENDPOINT_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix)) ||
      WNS_HOST_RE.test(url.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * 订阅登记入参。
 *
 * 两组字段互斥但都允许同时缺省 —— 那样登记出来的设备只有「已登记、不可推」，
 * 用途是让服务端知道这台设备存在（用于灰度分桶与版本闸门），
 * 不该因为「没开通知」就拒绝登记。
 */
export const subscribeSchema = z.object({
  platform: z.enum(['android', 'ios', 'harmony', 'web']),
  deviceId: z.string().min(1).max(64),
  appVersionCode: z.number().int().min(0).max(1_000_000).optional(),
  subscription: z
    .object({
      endpoint: z
        .string()
        .url()
        .max(2048)
        .refine(isKnownPushEndpoint, { message: '不支持的 Web Push 订阅地址' }),
      p256dh: z.string().min(1).max(255),
      auth: z.string().min(1).max(255),
    })
    .optional(),
  token: z.string().min(1).max(512).optional(),
});
export type SubscribeInput = z.infer<typeof subscribeSchema>;

export const unsubscribeSchema = z.object({
  deviceId: z.string().min(1).max(64),
});
export type UnsubscribeInput = z.infer<typeof unsubscribeSchema>;
