const ACCESS_TOKEN_KEY = 'cp_access_token';
const REFRESH_TOKEN_KEY = 'cp_refresh_token';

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

export type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

export function handleUnauthorized(): void {
  tokenStore.clear();
  if (unauthorizedHandler) {
    unauthorizedHandler();
    return;
  }
  if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
    window.location.replace('/login');
  }
}
