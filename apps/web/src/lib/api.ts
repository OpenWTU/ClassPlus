/**
 * ClassPlus API client
 * ---------------------------------------------------------------------------
 * 约定（业务 agent 必读）：
 *  - 所有路径都是 **相对 `/api` 的路径**，例如 `api.get('/activities')`
 *    实际请求 `GET /api/activities`；开发期由 vite proxy 转发到 127.0.0.1:3100。
 *  - 自动附带 `Authorization: Bearer <accessToken>`（可用 `auth:false` 关闭）。
 *  - 收到 401 时：用 refreshToken 刷新 **一次** 并重放原请求；刷新失败 → 清空
 *    token 并回调 `setUnauthorizedHandler` 注册的处理器（AuthProvider 会清空用户态，
 *    AppShell 的守卫随即跳 `/login`）。
 *  - 所有失败统一抛 `ApiError`，`message` 取后端 `{statusCode,code,message,details?}`
 *    的 `message`，业务层直接 `toast.error(err.message)` 即可。
 */

import { noteNetworkFailure, noteNetworkSuccess } from '@/lib/net/status';

export const API_BASE = '/api';

const ACCESS_TOKEN_KEY = 'cp_access_token';
const REFRESH_TOKEN_KEY = 'cp_refresh_token';

/* -------------------------------------------------------------------------- */
/* 错误                                                                        */
/* -------------------------------------------------------------------------- */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  get isForbidden(): boolean {
    return this.status === 403;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }
}

/** 把任意异常转成可读文案（业务层直接用） */
export function errorMessage(err: unknown, fallback = '请求失败，请稍后重试'): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

/* -------------------------------------------------------------------------- */
/* Token 存储                                                                  */
/* -------------------------------------------------------------------------- */

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn?: number;
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* 隐私模式等场景静默失败 */
  }
}

const VIEW_AS_KEY = 'classplus.viewAs';

type TokenChangeListener = () => void;
const tokenChangeListeners = new Set<TokenChangeListener>();

function notifyTokenChange(): void {
  for (const listener of [...tokenChangeListeners]) {
    try {
      listener();
    } catch {
      /* 单个订阅方失败不影响 token 写入 */
    }
  }
}

export const tokenStore = {
  access(): string | null {
    return readStorage(ACCESS_TOKEN_KEY);
  },
  /**
   * 当前身份切换目标，格式 `<slug>:<role>`。
   *
   * 存在 localStorage 而不是 React state，是因为 api 层是纯函数、拿不到组件状态；
   * 切换后需要 invalidate 所有 query 才会真正重新拉数据（角色变了，可见范围也变了）。
   */
  viewAs(): string | null {
    return readStorage(VIEW_AS_KEY);
  },
  setViewAs(value: string | null): void {
    writeStorage(VIEW_AS_KEY, value);
  },
  refresh(): string | null {
    return readStorage(REFRESH_TOKEN_KEY);
  },
  set(pair: TokenPair): void {
    writeStorage(ACCESS_TOKEN_KEY, pair.accessToken);
    writeStorage(REFRESH_TOKEN_KEY, pair.refreshToken);
    notifyTokenChange();
  },
  clear(): void {
    writeStorage(ACCESS_TOKEN_KEY, null);
    writeStorage(REFRESH_TOKEN_KEY, null);
    /**
     * 降权态要跟 token 一起清。
     *
     * 不清的话：A 账号降权成学生 → 登出 → B 账号登录，`useState(() => viewAs())`
     * 会把旧值读回来，第一个请求就带着 A 的降权 header，B 莫名其妙变成学生视角。
     */
    writeStorage(VIEW_AS_KEY, null);
    notifyTokenChange();
  },
  hasSession(): boolean {
    return Boolean(readStorage(ACCESS_TOKEN_KEY) || readStorage(REFRESH_TOKEN_KEY));
  },
  /** 订阅 token 变化（登录、刷新、登出）；返回解绑函数 */
  onChange(listener: TokenChangeListener): () => void {
    tokenChangeListeners.add(listener);
    return () => tokenChangeListeners.delete(listener);
  },
};

/* -------------------------------------------------------------------------- */
/* 未授权回调（由 AuthProvider 注册，避免 api ↔ auth 循环依赖）                 */
/* -------------------------------------------------------------------------- */

type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

function handleUnauthorized(): void {
  tokenStore.clear();
  if (unauthorizedHandler) {
    unauthorizedHandler();
    return;
  }
  if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
    window.location.replace('/login');
  }
}

/* -------------------------------------------------------------------------- */
/* 请求                                                                        */
/* -------------------------------------------------------------------------- */

export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue | QueryValue[]>;

export interface RequestOptions extends Omit<RequestInit, 'body' | 'method'> {
  /** 查询参数，undefined/null 会被丢弃 */
  query?: QueryParams;
  /** body：普通对象走 JSON；FormData/Blob/ArrayBuffer/string 原样发送 */
  body?: unknown;
  /** 是否附带 token，默认 true */
  auth?: boolean;
  /** 401 时不尝试刷新（登录/刷新接口内部使用） */
  skipRefresh?: boolean;
  /** 单次请求超时（毫秒，默认 30000；0 表示不限时） */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  if (timeoutMs <= 0) return fetch(url, init);
  const controller = new AbortController();
  const external = init.signal;
  const onExternalAbort = () => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) {
      controller.abort(external.reason);
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (external) external.removeEventListener('abort', onExternalAbort);
  }
}

const NO_REFRESH_PATHS = ['/auth/login', '/auth/refresh', '/auth/logout'];

export function buildUrl(path: string, query?: QueryParams): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  let url = `${API_BASE}${normalized}`;
  if (!query) return url;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      for (const v of value) {
        if (v === undefined || v === null) continue;
        search.append(key, String(v));
      }
    } else {
      search.append(key, String(value));
    }
  }
  const qs = search.toString();
  if (qs) url += `?${qs}`;
  return url;
}

function isRawBody(body: unknown): body is BodyInit {
  return (
    typeof body === 'string' ||
    body instanceof FormData ||
    body instanceof Blob ||
    body instanceof ArrayBuffer ||
    body instanceof URLSearchParams ||
    (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream)
  );
}

async function parseBody(res: Response): Promise<unknown> {
  if (res.status === 204 || res.status === 205) return undefined;
  const contentType = res.headers.get('content-type') ?? '';
  const text = await res.text();
  if (!text) return undefined;
  if (contentType.includes('application/json')) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

function toApiError(res: Response, payload: unknown): ApiError {
  const data = (payload ?? {}) as Record<string, unknown>;
  const message =
    (typeof data.message === 'string' && data.message) ||
    (Array.isArray(data.message) ? (data.message as string[]).join('；') : '') ||
    res.statusText ||
    '请求失败';
  const code = typeof data.code === 'string' && data.code ? data.code : `http_${res.status}`;
  return new ApiError(res.status, code, message, data.details);
}

/* --- 刷新：并发去重，只刷一次 -------------------------------------------------- */

type RefreshOutcome = 'ok' | 'stale' | 'invalid' | 'transient';
let refreshInFlight: Promise<RefreshOutcome> | null = null;

/**
 * 读 access token 的 `sub`（personId）用于判断「跨标签页换账号」。
 * 仅解码不做验签，验签始终在服务端；这里只决定是否重放旧请求。
 */
function tokenSubject(token: string | null): string | null {
  if (!token) return null;
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { sub?: unknown };
    return typeof json.sub === 'string' ? json.sub : null;
  } catch {
    return null;
  }
}

/**
 * 跨标签页互斥锁：防止多个标签页在 accessToken 过期瞬间并发提交同一个 refreshToken，
 * 触发后端严格轮换的 reuse detection（revokeAllForPerson）导致全设备被踢下线。
 */
async function withCrossTabRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks && typeof locks.request === 'function') {
    return locks.request('classplus_token_refresh', fn);
  }
  return fn();
}

async function refreshTokens(): Promise<RefreshOutcome> {
  const initialRefresh = tokenStore.refresh();
  if (!initialRefresh) return 'invalid';

  if (!refreshInFlight) {
    refreshInFlight = withCrossTabRefreshLock(async (): Promise<RefreshOutcome> => {
      // 拿到跨标签页锁后重新读取：若前一个标签页刚完成轮换，直接返回 stale 复用新 token
      const refreshToken = tokenStore.refresh();
      if (!refreshToken) return 'invalid';
      if (refreshToken !== initialRefresh) return 'stale';
      try {
        const res = await fetchWithTimeout(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken }),
        }, DEFAULT_TIMEOUT_MS);
        noteNetworkSuccess();
        if (!res.ok) {
          /*
           * 只有服务端明确否认 refresh token 才算登录失效。
           * 5xx / 429 是暂时不可用，不能把用户直接登出。
           */
          if (res.status === 400 || res.status === 401 || res.status === 403) {
            // 其它标签页可能已经用同一个 refresh token 完成轮换并写回了新值。
            return tokenStore.refresh() === refreshToken ? 'invalid' : 'stale';
          }
          return 'transient';
        }
        const data = (await res.json()) as Partial<TokenPair>;
        if (!data.accessToken || !data.refreshToken) return 'transient';
        /*
         * 请求期间用户可能已经登出，或另一标签页/登录流程已经换了一组 token。
         * 此时绝不能把旧请求的结果写回，否则会“登出后会话复活”或覆盖新账号。
         */
        if (tokenStore.refresh() !== refreshToken) return 'stale';
        tokenStore.set({
          accessToken: data.accessToken,
          refreshToken: data.refreshToken,
          expiresIn: data.expiresIn,
        });
        return 'ok';
      } catch (err) {
        noteNetworkFailure(err);
        return 'transient';
      } finally {
        // 下一个 tick 释放，保证等待者都拿到同一结果
        setTimeout(() => {
          refreshInFlight = null;
        }, 0);
      }
    });
  }
  return refreshInFlight;
}

async function send(method: string, path: string, options: RequestOptions): Promise<Response> {
  const { query, body, auth = true, skipRefresh, timeoutMs = DEFAULT_TIMEOUT_MS, headers, ...init } = options;
  const finalHeaders = new Headers(headers);
  // 本次请求所属会话代次：只用发起时的 token 对应账号做鉴权，绝不跨账号重放
  const startedAccess = auth ? tokenStore.access() : null;
  const startedSubject = tokenSubject(startedAccess);
  if (auth) {
    const token = tokenStore.access();
    if (token) finalHeaders.set('Authorization', `Bearer ${token}`);
    // 身份切换（只能降不能升）：见后端 auth/view-as.ts
    const viewAs = tokenStore.viewAs();
    if (viewAs) finalHeaders.set('X-View-As', viewAs);
  }
  if (!finalHeaders.has('Accept')) finalHeaders.set('Accept', 'application/json');

  let payload: BodyInit | undefined;
  if (body !== undefined && body !== null) {
    if (isRawBody(body)) {
      payload = body;
    } else {
      finalHeaders.set('Content-Type', 'application/json');
      payload = JSON.stringify(body);
    }
  }

  const url = buildUrl(path, query);
  /*
   * 网络层失败要喂给 `lib/net/status.ts`：
   * `navigator.onLine` 说不准（连了校园 WiFi 但没有外网最常见），
   * 所以离线提示条靠"最近 10 秒内 ≥2 次 fetch 网络层失败"来判定。
   * 这里只统计**网络层**错误（TypeError），HTTP 4xx/5xx 不算 —— 那说明网是通的。
   */
  let res: Response;
  try {
    res = await fetchWithTimeout(url, { ...init, method, headers: finalHeaders, body: payload }, timeoutMs);
  } catch (err) {
    noteNetworkFailure(err);
    throw err;
  }
  noteNetworkSuccess();

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const refreshable = !skipRefresh && !NO_REFRESH_PATHS.some((p) => normalizedPath.startsWith(p));

  if (res.status === 401 && auth && refreshable) {
    const currentAccess = tokenStore.access();
    let refreshResult: RefreshOutcome;
    if (currentAccess && currentAccess !== startedAccess) {
      /*
       * 发请求到收到 401 之间，其它标签页已换过 token。
       * 同账号（sub 相同）可安全用新 token 重放；换账号则拒绝，
       * 否则旧会话的 mutation 会以新登录账号身份执行。
       */
      refreshResult =
        startedSubject && tokenSubject(currentAccess) === startedSubject ? 'stale' : 'invalid';
      if (refreshResult === 'invalid') {
        throw new ApiError(409, 'auth_session_changed', '登录账号或会话已变更，请刷新页面后重试');
      }
    } else {
      refreshResult = await refreshTokens();
    }
    if (refreshResult === 'ok' || refreshResult === 'stale') {
      const retryHeaders = new Headers(headers);
      const token = tokenStore.access();
      if (!token) {
        // 等待刷新期间已登出：不重放请求，也不再触发一次 unauthorized。
        throw toApiError(res, await parseBody(res));
      }
      // 刷新/换新期间若账号已变（跨代），不重放任何旧会话请求
      if (!startedSubject || tokenSubject(token) !== startedSubject) {
        throw new ApiError(409, 'auth_session_changed', '登录账号或会话已变更，请刷新页面后重试');
      }
      retryHeaders.set('Authorization', `Bearer ${token}`);
      if (!retryHeaders.has('Accept')) retryHeaders.set('Accept', 'application/json');
      if (payload !== undefined && !isRawBody(body)) {
        retryHeaders.set('Content-Type', 'application/json');
      }

      /**
       * **重试必须重新带上 `X-View-As`**（2026-12-09 安全审查 M3）。
       *
       * 原来重试是从原始 `headers` 重建的，只补了 `Authorization` ——
       * 降权头丢了。于是：班长切到"同学视角"检查页面 → access 到期
       * → 某个请求 401 → 刷新后重试**以真实身份**返回数据
       * → 界面仍显示"已降权"徽章，实际看到的是班长全量数据。
       *
       * 服务端校验是严的，所以这不是越权；但它让"降权预览"这个
       * 自查工具失真 —— 你以为看到的是学生能看到的东西，其实不是。
       */
      const retryViewAs = tokenStore.viewAs();
      if (retryViewAs) retryHeaders.set('X-View-As', retryViewAs);
      else retryHeaders.delete('X-View-As');
      try {
        res = await fetchWithTimeout(url, { ...init, method, headers: retryHeaders, body: payload }, timeoutMs);
      } catch (err) {
        noteNetworkFailure(err);
        throw err;
      }
      noteNetworkSuccess();
    } else if (refreshResult === 'invalid') {
      handleUnauthorized();
      throw toApiError(res, await parseBody(res));
    } else {
      /*
       * 网络/5xx 等暂时失败：保留本地凭证，让用户保持登录态并稍后重试。
       * 不能继续抛原始的 401 —— AuthProvider 会把 401/403 当作“服务端明确否认”
       * 并清空会话，这样区分 refresh invalid / transient 就失去意义了。
       */
      throw new ApiError(
        503,
        'auth_refresh_unavailable',
        '网络异常，暂时无法验证登录状态，请稍后重试',
      );
    }
  }

  if (res.status === 401 && auth) {
    handleUnauthorized();
  }

  if (!res.ok) {
    throw toApiError(res, await parseBody(res));
  }
  return res;
}

async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const res = await send(method, path, options);
  if (options.headers && new Headers(options.headers).get('Accept') === 'application/octet-stream') {
    return (await res.blob()) as unknown as T;
  }
  return (await parseBody(res)) as T;
}

export const api = {
  request,
  get<T>(path: string, options?: RequestOptions): Promise<T> {
    return request<T>('GET', path, options);
  },
  post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('POST', path, { ...options, body });
  },
  patch<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('PATCH', path, { ...options, body });
  },
  put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('PUT', path, { ...options, body });
  },
  del<T>(path: string, options?: RequestOptions): Promise<T> {
    return request<T>('DELETE', path, options);
  },
  /** 需要原始 Response（下载、导出、SSE 等） */
  async response(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
    return send(method, path, options);
  },
};

export type Api = typeof api;
