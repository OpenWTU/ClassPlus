/**
 * 外部扫码落地（/checkin?a=&t=）的纯解析工具：不碰 DOM / 网络，可单测。
 *
 * 微信 / QQ / 系统相机扫大屏码后打开的就是这个地址。登录跳转必须保留它，
 * 同时把原码换成一次性落地票据（见 scanLanding.ts）。
 */

export const SCAN_TICKET_PREFIX = 'st1_';

const ACTIVITY_ID_RE = /^\d{1,19}$/;
/** 与后端 checkinSchema.token 一致（也接受票据前缀 st1_） */
const TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;

export interface ScanLandingParams {
  activityId: string;
  token: string;
}

/** 从 `?a=..&t=..` 读取扫码落地参数；缺一或格式不对返回 null */
export function parseScanParams(search: string): ScanLandingParams | null {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  } catch {
    return null;
  }
  const activityId = (params.get('a') ?? '').trim();
  const token = (params.get('t') ?? '').trim();
  if (!ACTIVITY_ID_RE.test(activityId) || !TOKEN_RE.test(token)) return null;
  return { activityId, token };
}

/**
 * 从登录回跳地址（`/checkin?a=..&t=..`）里解析扫码参数。
 * 只认站内 `/checkin`，外链/其他路由一律当没有扫码落地。
 */
export function parseScanFromReturnPath(path: string): ScanLandingParams | null {
  const safe = sanitizeReturnPath(path);
  if (!safe) return null;
  try {
    const u = new URL(safe, 'http://classplus.local');
    if (u.pathname !== '/checkin') return null;
    return parseScanParams(u.search);
  } catch {
    return null;
  }
}

/**
 * 登录后回跳地址只允许站内路径，防止开放重定向。
 * 拒绝 //evil、反斜杠、控制字符、超长串，以及回登录页自身。
 */
export function sanitizeReturnPath(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim();
  if (!value || value.length > 2048) return null;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  if (value === '/login' || value.startsWith('/login?') || value.startsWith('/login#') || value.startsWith('/login/')) {
    return null;
  }
  return value;
}

export function isScanTicketToken(token: string): boolean {
  return token.startsWith(SCAN_TICKET_PREFIX);
}
