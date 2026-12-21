/**
 * HTTP 安全与反代配置纯函数工具（抽离自 main.ts 以便单元测试）。
 */

export type TrustProxySetting = boolean | number | string | string[];

/**
 * 解析 `TRUST_PROXY` 环境变量：
 * - 未配置 / 空字符串：默认 `'loopback'`（兼容本机 Nginx 反代）
 * - `'true'` / `'false'`：转为布尔值
 * - 非负整数字符串（如 `'1'`、`'2'`）：转为跳数
 * - 逗号分隔的 CIDR / 预设名（如 `'loopback, 10.0.0.0/8'`）：转为数组
 * - 单个预设名或 CIDR（如 `'uniquelocal'`）：保留字符串
 */
export function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return 'loopback';

  const lower = trimmed.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;

  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }

  if (trimmed.includes(',')) {
    const parts = trimmed
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    return parts.length > 0 ? parts : 'loopback';
  }

  return trimmed;
}

/**
 * 解析 `FORBID_NON_WHITELISTED` 环境变量，支持按环境灰度开启严格入参校验。
 */
export function parseForbidNonWhitelisted(raw: string | undefined): boolean {
  return (raw ?? '').trim().toLowerCase() === 'true';
}

/**
 * 构建基础安全响应头；生产环境下自动追加 HSTS 与严格 API CSP 兜底头。
 */
export function buildSecurityHeaders(isProduction: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-DNS-Prefetch-Control': 'off',
    'Permissions-Policy': 'camera=(self), geolocation=(self), microphone=()',
  };
  if (isProduction) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
    headers['Content-Security-Policy'] = "default-src 'none'; frame-ancestors 'none'";
  }
  return headers;
}
