/**
 * 外部扫码落地的状态与「登录缓冲票据」交换。
 *
 * 流程：
 *   1. 微信/QQ/浏览器打开 `/checkin?a=<id>&t=<30秒大屏码>`；
 *   2. 页面一落地就调用 `POST /activities/:id/checkin-ticket`，拿一张
 *      5 分钟一次性票据并存入 sessionStorage（在登录跳转之前，避免原码过期）；
 *   3. 未登录 → AppShell 记住完整地址并带 `redirect` 去登录；
 *   4. 登录成功 → 回到原地址，`/checkin` 用票据自动提交，不再要求扫码；
 *   5. 已登录直接落地 → 同样先换票据再提交，定位授权慢一点也不会过期。
 *
 * 交换失败（原码本来就过期/已被用尽）时退回原 token，行为与旧版一致。
 */

import { api } from '@/lib/api';
import {
  SCAN_TICKET_PREFIX,
  parseScanFromReturnPath,
  sanitizeReturnPath,
  type ScanLandingParams,
} from './scanLandingPure';

const PENDING_KEY = 'cp.scan.landing.v1';
const TICKET_KEY = 'cp.scan.ticket.v1';
const REDIRECT_KEY = 'cp.login.redirect.v1';
/** 票据临近过期的安全余量：避免拿到手只剩几百毫秒就过期 */
const TICKET_SAFETY_MS = 15_000;

export interface PendingScan extends ScanLandingParams {
  savedAt: number;
}

interface CachedTicket {
  activityId: string;
  sourceToken: string;
  ticket: string;
  expiresAt: number;
}

interface TicketResponse {
  activityId: string;
  ticket: string;
  expiresAt: string;
  ttlSeconds?: number;
}

const inFlight = new Map<string, Promise<string | null>>();

function sessionGet(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function sessionSet(key: string, value: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch {
    /* 某些 WebView 禁用 storage：退化为每个页面单独换票，仍能工作 */
  }
}

function readJson<T>(key: string): T | null {
  const raw = sessionGet(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    sessionSet(key, value === null ? null : JSON.stringify(value));
  } catch {
    sessionSet(key, null);
  }
}

function readPending(): PendingScan | null {
  const p = readJson<PendingScan>(PENDING_KEY);
  if (!p || typeof p.activityId !== 'string' || typeof p.token !== 'string') return null;
  return p;
}

function readCachedTicket(): CachedTicket | null {
  const t = readJson<CachedTicket>(TICKET_KEY);
  if (!t || typeof t.ticket !== 'string' || typeof t.expiresAt !== 'number') return null;
  return t;
}

/** 记住本次扫码落地；同一条码重复调用不重置（保留已换到的票据对应关系） */
export function rememberScanLanding(params: ScanLandingParams): PendingScan {
  const existing = readPending();
  const savedAt = Date.now();
  if (!existing || existing.activityId !== params.activityId || existing.token !== params.token) {
    const saved: PendingScan = { ...params, savedAt };
    writeJson(PENDING_KEY, saved);
    const cached = readCachedTicket();
    if (cached && (cached.activityId !== params.activityId || cached.sourceToken !== params.token)) {
      writeJson(TICKET_KEY, null);
    }
    return saved;
  }
  return existing;
}

/**
 * 用当前仍有效的大屏码/静态码换一张 5 分钟一次性票据。
 * 已缓存未过期或同码正在交换时复用结果；任何失败返回 null（调用方回退原 token）。
 */
export function primeScanTicket(activityId: string, sourceToken: string): Promise<string | null> {
  if (!activityId || !sourceToken) return Promise.resolve(null);
  if (sourceToken.startsWith(SCAN_TICKET_PREFIX)) return Promise.resolve(sourceToken);

  const cached = readCachedTicket();
  if (
    cached &&
    cached.activityId === activityId &&
    cached.sourceToken === sourceToken &&
    cached.expiresAt > Date.now() + TICKET_SAFETY_MS
  ) {
    return Promise.resolve(cached.ticket);
  }

  const key = `${activityId}:${sourceToken}`;
  const pending = inFlight.get(key);
  if (pending) return pending;

  const task = (async () => {
    try {
      const res = await api.post<TicketResponse>(
        `/activities/${encodeURIComponent(activityId)}/checkin-ticket`,
        { token: sourceToken },
        { auth: false, skipRefresh: true, timeoutMs: 8000 },
      );
      const ticket = typeof res?.ticket === 'string' ? res.ticket.trim() : '';
      if (!ticket) return null;
      const parsed = Date.parse(res.expiresAt ?? '');
      const expiresAt = Number.isFinite(parsed) ? parsed : Date.now() + 4 * 60_000;
      const saved: CachedTicket = { activityId, sourceToken, ticket, expiresAt };
      writeJson(TICKET_KEY, saved);
      return ticket;
    } catch {
      return null;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, task);
  return task;
}

/** 提交时优先使用落地票据；换不到则退回原 token（保持旧行为） */
export async function resolveScanToken(activityId: string, token: string): Promise<string> {
  const ticket = await primeScanTicket(activityId, token);
  return ticket ?? token;
}

/**
 * 若 path 是 `/checkin?a=&t=` 落地地址：记住它并立刻换票（幂等，可重复调用）。
 * AppShell 登录跳转前、LoginPage 读取 redirect 时、CheckinPage 挂载时都会调用。
 */
export function primeScanFromPath(path: string): ScanLandingParams | null {
  const params = parseScanFromReturnPath(path);
  if (!params) return null;
  rememberScanLanding(params);
  void primeScanTicket(params.activityId, params.token);
  return params;
}

/** 清理本次扫码落地缓存（成功提交或放弃时调用） */
export function clearScanLanding(): void {
  writeJson(PENDING_KEY, null);
  writeJson(TICKET_KEY, null);
}

/** 给登录页跳转留一小段等待时间，确保票据请求落盘后再整页 reload */
export async function waitForScanFromPath(path: string, timeoutMs = 1500): Promise<void> {
  const params = parseScanFromReturnPath(path);
  if (!params) return;
  const ticket = primeScanTicket(params.activityId, params.token);
  await Promise.race([
    ticket.then(() => undefined),
    new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
  ]);
}

/* -------------------------------------------------------------------------- */
/* 登录回跳地址                                                                */
/* -------------------------------------------------------------------------- */

function readStoredRedirect(): string | null {
  const raw = sessionGet(REDIRECT_KEY);
  return sanitizeReturnPath(raw);
}

export function saveLoginRedirect(target: string | null | undefined): void {
  const safe = sanitizeReturnPath(target);
  sessionSet(REDIRECT_KEY, safe && safe !== '/' ? safe : null);
}

/** 查询参数优先，其次 sessionStorage（SSO 全页跳转后仍能找回） */
export function readLoginRedirect(): string {
  let query: string | null = null;
  try {
    query = sanitizeReturnPath(new URLSearchParams(window.location.search).get('redirect'));
  } catch {
    query = null;
  }
  if (query) {
    saveLoginRedirect(query);
    return query;
  }
  return readStoredRedirect() ?? '/';
}

export function clearLoginRedirect(): void {
  sessionSet(REDIRECT_KEY, null);
}
