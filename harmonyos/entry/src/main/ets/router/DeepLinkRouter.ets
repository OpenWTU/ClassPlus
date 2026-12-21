/**
 * ClassPlus HarmonyOS NEXT 域名隔离与 DeepLink 路由器。
 *
 * 与 Android `MainActivity.kt` 保持一致的安全边界：
 * - 只有 `IN_APP_HOSTS` 允许注入 `ClassPlusNative` 桥对象；
 * - `SSO_NAV_HOSTS` 允许在 ArkWeb 内完成校园统一身份认证跳转，但绝不暴露原生桥；
 * - 其余外链一律交由系统浏览器打开。
 */

export const DEFAULT_ORIGIN = 'https://classplus.openwtu.cn';

export const IN_APP_HOSTS: ReadonlySet<string> = new Set([
  'classplus.openwtu.cn',
  'localhost',
  '127.0.0.1',
]);

export const SSO_NAV_HOSTS: ReadonlySet<string> = new Set([
  'auth.wtu.edu.cn',
  'ids.wtu.edu.cn',
]);

export function extractHost(rawUrl: string): string | null {
  const match = /^https?:\/\/([^/:?#]+)/i.exec(rawUrl.trim());
  return match ? match[1].toLowerCase() : null;
}

export function isTrustedAppUrl(rawUrl: string): boolean {
  const host = extractHost(rawUrl);
  return host !== null && IN_APP_HOSTS.has(host);
}

export function isAllowedInWebView(rawUrl: string): boolean {
  const host = extractHost(rawUrl);
  if (!host) return false;
  return IN_APP_HOSTS.has(host) || SSO_NAV_HOSTS.has(host);
}

/**
 * 解析 `classplus://open?path=/checkin` 为安全的站内绝对 URL。
 * 拒绝协议相对路径（`//evil.com`）与路径穿越（`..`）。
 */
export function resolveDeepLink(rawUri: string, origin: string = DEFAULT_ORIGIN): string | null {
  if (!rawUri || !rawUri.startsWith('classplus://')) return null;
  const queryIdx = rawUri.indexOf('?');
  if (queryIdx < 0) return `${origin}/`;
  const params = rawUri.slice(queryIdx + 1).split('&');
  for (const pair of params) {
    const eq = pair.indexOf('=');
    const key = eq >= 0 ? pair.slice(0, eq) : pair;
    if (key !== 'path') continue;
    const rawPath = decodeURIComponent(eq >= 0 ? pair.slice(eq + 1) : '');
    if (!rawPath.startsWith('/') || rawPath.startsWith('//') || rawPath.includes('..')) {
      return `${origin}/`;
    }
    return `${origin}${rawPath}`;
  }
  return `${origin}/`;
}
