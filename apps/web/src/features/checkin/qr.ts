/**
 * 二维码内容解析 —— 后端 `issueQrCode` 生成的 payload 形如：
 *   `<WEB_BASE_URL>/checkin?a=<activityId>&t=<token>`
 *
 * 所以「扫到的是 URL」时同时能拿到活动与 token；也兼容学生把 token 手抄下来的场景。
 */

export interface ParsedQr {
  activityId: string | null;
  token: string | null;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ACTIVITY_ID_RE = /^\d{1,19}$/;

function pick(params: URLSearchParams): ParsedQr | null {
  const token = params.get('t') ?? params.get('token');
  const activityId = params.get('a') ?? params.get('activityId') ?? params.get('id');
  if (!token) return null;
  return {
    activityId: activityId && ACTIVITY_ID_RE.test(activityId) ? activityId : null,
    token,
  };
}

export function parseQrPayload(text: string): ParsedQr {
  const raw = (text ?? '').trim();
  if (!raw) return { activityId: null, token: null };

  // 1) 完整 URL（http/https/自定义协议都由 URL 解析）
  try {
    const parsed = pick(new URL(raw).searchParams);
    if (parsed) return parsed;
  } catch {
    /* 不是绝对 URL，继续往下试 */
  }

  // 2) 带 `?` 的相对路径（例如 `/checkin?a=1&t=xxx`）
  const queryStart = raw.indexOf('?');
  if (queryStart >= 0) {
    const parsed = pick(new URLSearchParams(raw.slice(queryStart + 1)));
    if (parsed) return parsed;
  }

  // 3) 裸 token（手抄兜底）
  if (TOKEN_RE.test(raw)) return { activityId: null, token: raw };

  return { activityId: null, token: null };
}
