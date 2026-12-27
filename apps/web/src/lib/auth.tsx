import { useQueryClient } from '@tanstack/react-query';
import type {
  AuthContext,
  ExternalMemberRole,
  GrantRoleName,
  SessionUser,
  WorkspaceItem,
} from '@classplus/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError, api, setUnauthorizedHandler, tokenStore } from './api';
import { collectDeviceProfile, deviceId, deviceKey } from '@/lib/device';
import { caps } from '@/lib/capability';
import { clearPushSubscription, disablePush } from '@/lib/push';

const WORKSPACE_KEY = 'cp_workspace';

/** 能管理班级的角色（与 shared 的 MANAGE_ROLES 一致，前端本地副本避免运行时依赖） */
const MANAGE_ROLES: readonly string[] = ['class_admin', 'cross_class_admin', 'platform_admin', 'super_admin'];

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous';

export interface Grant {
  role: GrantRoleName;
  scopeType: string;
  scopeId: string;
}

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn?: number;
  mustChangePassword?: boolean;
}

export interface LoginResult {
  mustChangePassword: boolean;
}

/**
 * useAuth() 的返回形态（业务 agent 直接依赖，勿改字段名）
 * ---------------------------------------------------------------
 * status            'loading' | 'authenticated' | 'anonymous'
 * user              当前用户 SessionUser | null
 * workspaces        可进入的工作区列表 WorkspaceItem[]
 * platform          是否平台管理员
 * grants            授权列表 {role, scopeType, scopeId}[]
 * currentWorkspace  当前工作区（localStorage 记忆，缺省取第一个）| null
 * setWorkspace      切换工作区（按 slug）
 * logout            登出（清 token + 清 query cache）
 * refreshMe         重新拉 GET /auth/me
 * login             学号密码登录，返回 {mustChangePassword}
 * isAuthenticated   status === 'authenticated'
 * canManage         当前工作区是否可管理（班长/平台）
 * hasRole(roles)    当前工作区角色是否命中（平台管理员直通）
 */
export interface AuthValue {
  status: AuthStatus;
  user: SessionUser | null;
  workspaces: WorkspaceItem[];
  platform: boolean;
  grants: Grant[];
  currentWorkspace: WorkspaceItem | null;
  setWorkspace: (slug: string) => void;
  /**
   * 身份切换（只能降不能升）。
   * `viewAs` 形如 `<slug>:<role>`；`null` 表示用真实身份。
   */
  viewAs: string | null;
  setViewAs: (value: string | null) => void;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
  /** /auth/me 因网络/5xx 暂时无法完成；此时保留凭证并允许重试 */
  sessionError: boolean;
  login: (input: { sno: string; password: string }) => Promise<LoginResult>;
  /** SSO 回调后直接把服务端签发的令牌接管过来 */
  adoptTokens: (accessToken: string, refreshToken: string) => Promise<void>;
  isAuthenticated: boolean;
  canManage: boolean;
  /**
   * 当前工作区是否可做班委操作（班委及以上，含班长/平台）。
   *
   * 和 `canManage`（班长及以上）分开：签到管理、代签、导出、结算这些是
   * **班委**的权限，后端 `@RequireRole('class_officer')` 放行的也是班委。
   * 只用一个 canManage 会让学委/团支书/各委员看不到入口。
   */
  canOfficer: boolean;
  hasRole: (roles: readonly ExternalMemberRole[] | readonly string[]) => boolean;
}

const AuthContextValue = createContext<AuthValue | null>(null);

function readWorkspaceSlug(): string | null {
  try {
    return window.localStorage.getItem(WORKSPACE_KEY);
  } catch {
    return null;
  }
}

function writeWorkspaceSlug(slug: string | null): void {
  try {
    if (slug) window.localStorage.setItem(WORKSPACE_KEY, slug);
    else window.localStorage.removeItem(WORKSPACE_KEY);
  } catch {
    /* ignore */
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>(() =>
    tokenStore.hasSession() ? 'loading' : 'anonymous',
  );
  const [context, setContext] = useState<AuthContext | null>(null);
  const [workspaceSlug, setWorkspaceSlug] = useState<string | null>(() => readWorkspaceSlug());
  const [viewAs, setViewAsState] = useState<string | null>(() => tokenStore.viewAs());
  const [sessionError, setSessionError] = useState(false);
  const authEpoch = useRef(0);
  const contextRef = useRef<AuthContext | null>(null);

  const resetToAnonymous = useCallback((clearPush = true) => {
    authEpoch.current += 1;
    contextRef.current = null;
    // 服务端明确否认或本地登出时，原生后台会话与本机推送也必须一起停掉。
    caps.session.clear();
    if (clearPush) void clearPushSubscription();
    try {
      /*
       * 设备盐不能跟着登出清掉。
       *
       * `deviceId = salt + UA + canvas`，服务端「同一台设备 2 小时内只能有一个账号」
       * 先按 deviceId 命中（auth.service.ts 的 guardDeviceSwitching）。登出后换盐，
       * 下一个账号就是一个从未见过的 deviceId：第一条规则直接落空，第二条按 deviceKey
       * 追查时又会把「salt 变了」当成同型号手机碰撞而放行 —— 等于绕过了换号拦截。
       * 盐存在哪里（localStorage / sessionStorage）就在哪里原样保留。
       */
      const deviceSalt = sessionStorage.getItem('cp.device.salt');
      sessionStorage.clear();
      if (deviceSalt) sessionStorage.setItem('cp.device.salt', deviceSalt);
    } catch {
      /* 隐私模式下可能不可用 */
    }
    try {
      localStorage.removeItem('cp_workspace');
    } catch {
      /* 同上 */
    }
    tokenStore.clear();
    setContext(null);
    setStatus('anonymous');
    setSessionError(false);
    queryClient.clear();
  }, [queryClient]);

  // api 层 401 兜底：清空登录态（AppShell 守卫会跳 /login）
  useEffect(() => {
    setUnauthorizedHandler(() => {
      resetToAnonymous();
    });
    return () => setUnauthorizedHandler(null);
  }, [resetToAnonymous]);

  const refreshMe = useCallback(async () => {
    const requestId = ++authEpoch.current;
    if (!tokenStore.hasSession()) {
      contextRef.current = null;
      setContext(null);
      setStatus('anonymous');
      setSessionError(false);
      return;
    }
    setSessionError(false);
    try {
      const data = await api.get<AuthContext>('/auth/me');
      if (requestId !== authEpoch.current) return;
      contextRef.current = data;
      setContext(data);
      setStatus('authenticated');
      setSessionError(false);

      /**
       * **启动时也要接管原生会话**，不能只在登录那一刻做。
       *
       * 2026-12-08 实测踩到：用户装新版时**本来就是登录状态**，
       * 于是他永远不会再走 `login()`，`adopt` 也就永远不会被调用 ——
       * 设置页一直显示「后台会话：未建立」，通知/到场证据全部静默失效。
       *
       * 也就是说：只有"登录"这一个入口是不够的，还得有"已经登录"这个入口。
       *
       * 重复调用是安全的：原生侧 `adoptSession` 会先看自己有没有会话，
       * 有就直接跳过（见 JsBridge.adoptSession），不会在
       * `platform_session` 里堆一串。而 `refreshMe` 在切身份、
       * 改密码后也会跑，正好顺带把"会话被服务端吊销"的情况自愈。
       */
      caps.session.adopt(tokenStore.access());
    } catch (err) {
      if (requestId !== authEpoch.current) return;
      /**
       * 区分"服务端明确否认"与"网络抖动"（2026-12-09 安全审查 M2）。
       *
       * 原来任何异常都 `tokenStore.clear()` 并踢到登录页 ——
       * 而 `api.get` 在网络层失败时抛的是 `TypeError`，不是 `ApiError`。
       * 于是 App 冷启动时地铁/校园网关握手失败，用户就被登出了。
       *
       * 只有服务端**明确**说"你这个身份不认"（401/403）才清凭证。
       * 网络类错误保留本地态，让界面显示离线兜底，而不是骗用户重新登录。
       */
      const definite = err instanceof ApiError && (err.status === 401 || err.status === 403);
      if (definite) {
        resetToAnonymous();
      } else {
        /*
         * 网络/超时：保留凭证与原生会话。
         * 没有已确认的 context 时不能把 status 设为 authenticated ——
         * AppShell 会因 !user 跳 /login，而 LoginPage 又因
         * status=authenticated 跳回 /，形成登录页 ↔ 工作台的重定向死循环。
         * 保持 loading，由 AppShell 展示“暂时无法确认登录状态”与重试按钮。
         */
        setSessionError(true);
        if (contextRef.current && tokenStore.hasSession()) {
          setStatus('authenticated');
        } else {
          setStatus(tokenStore.hasSession() ? 'loading' : 'anonymous');
        }
      }
    }
  }, [resetToAnonymous]);

  // 启动引导：有 token 就拉一次 /auth/me
  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  const login = useCallback(
    async (input: { sno: string; password: string }): Promise<LoginResult> => {
      // 让登录前发出的 /auth/me 结果失效，避免它晚到后覆盖新会话。
      const requestId = ++authEpoch.current;
      const tokens = await api.post<LoginResponse>(
        '/auth/login',
        // 带上设备指纹：服务端据此发现「同一台设备连续切账号」
        { ...input, deviceId: deviceId(), deviceKey: deviceKey() },
        { auth: false, skipRefresh: true },
      );
      tokenStore.set({
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: tokens.expiresIn,
      });

      /**
       * 把 access 交给原生，换一条**独立**的后台会话。
       *
       * 不交给原生的话，App 一退到后台（网页被回收）原生就没有任何凭证，
       * 通知轮询、到场证据上报、检查更新会**全部静默失效** ——
       * 而网页侧看起来一切正常，最难排查。
       *
       * 只在登录/SSO 这两个"会话起点"调用。**refresh 时不调用**：
       * 原生有自己那条轮换链，每次刷新都重新接管会在
       * `platform_session` 里每 15 分钟堆一条新会话。
       */
      // 登录是会话起点：强制重建原生的独立后台会话，不能因为原生还留着
      // 旧 TokenStore（可能服务端早已吊销）就跳过，否则旧链下次 refresh 会 401。
      const rebuilt = caps.session.rebuild(tokens.accessToken);
      if (!rebuilt.handed) caps.session.adopt(tokens.accessToken);
      setSessionError(false);

      /**
       * 登录成功后异步上报设备全量信号。
       * 不 await：采集里有电池/存储/媒体设备这些异步项，最长 1.5 秒，
       * 让它们拖慢登录不值得。失败一律静默 —— 这是后台档案，不影响用户。
       */
      void (async () => {
        try {
          const profile = await collectDeviceProfile();
          // 采集最多 1.5s，期间可能已登出或切换账号；旧账号的档案不能挂到新会话下。
          if (tokenStore.access() !== tokens.accessToken) return;
          await api.post('/auth/device-profile', {
            deviceId: deviceId(),
            deviceKey: deviceKey(),
            profile,
          });
        } catch {
          /* 档案上报失败不影响登录 */
        }
      })();
      const me = await api.get<AuthContext>('/auth/me');
      if (requestId !== authEpoch.current) {
        throw new ApiError(409, 'login_superseded', '登录状态已变化，请重试');
      }
      contextRef.current = me;
      setContext(me);
      setStatus('authenticated');
      setSessionError(false);
      return { mustChangePassword: Boolean(tokens.mustChangePassword || me.user.mustChangePassword) };
    },
    [],
  );

  const adoptTokens = useCallback(async (accessToken: string, refreshToken: string) => {
    const requestId = ++authEpoch.current;
    tokenStore.set({ accessToken, refreshToken, expiresIn: 900 });
    // SSO 回调是另一条会话起点，同样强制重建原生独立会话，替换掉旧 TokenStore
    const rebuilt = caps.session.rebuild(accessToken);
    if (!rebuilt.handed) caps.session.adopt(accessToken);
    const me = await api.get<AuthContext>('/auth/me');
    if (requestId !== authEpoch.current) {
      throw new ApiError(409, 'login_superseded', '登录状态已变化，请重试');
    }
    contextRef.current = me;
    setContext(me);
    setStatus('authenticated');
    setSessionError(false);
  }, []);

  const logout = useCallback(async () => {
    // 先作废进行中的 /auth/me，防止等待服务端登出期间旧请求把用户态写回来。
    authEpoch.current += 1;
    const refreshToken = tokenStore.refresh();
    /*
     * 本地登出不等待网络：弱网/离线时不能把用户卡在登录态。
     * disablePush() 在清 token 前**同步**发起服务端撤销请求（Authorization 头此时已捕获），
     * 随后继续取消浏览器订阅；/auth/logout 用 auth:false + 已捕获的 refreshToken，清 token 无影响。
     */
    void disablePush().catch(() => {
      /* 服务端撤销或浏览器取消订阅失败不影响本地登出 */
    });
    if (refreshToken) {
      void api
        .post('/auth/logout', { refreshToken }, { auth: false, skipRefresh: true })
        .catch(() => {
          /* 服务端失败也要本地登出 */
        });
    }
    // 本机订阅清理由 disablePush() 继续完成；这里立即清全部本地会话状态。
    resetToAnonymous(false);
  }, [resetToAnonymous]);

  /**
   * 切换身份。
   *
   * 除了写 storage，还必须 `refreshMe()` —— 降权后后端返回的 workspaces
   * 角色变了，可见范围也跟着变；只改本地 state 会出现「界面还是班长视角、
   * 请求已经被拒」的割裂。
   */
  const setViewAs = useCallback(
    (value: string | null) => {
      tokenStore.setViewAs(value);
      setViewAsState(value);
      /**
       * 先清缓存再重拉：所有 queryKey 都不含 viewAs 维度，不清的话
       * 降权后列表还是班长视角的旧数据，「以学生身份检查页面」就白看了。
       */
      queryClient.clear();
      void refreshMe();
    },
    [refreshMe, queryClient],
  );

  const setWorkspace = useCallback(
    (slug: string) => {
      writeWorkspaceSlug(slug);
      setWorkspaceSlug(slug);
      // 换班后旧的身份目标不再适用，回到真实身份
      tokenStore.setViewAs(null);
      setViewAsState(null);
      /*
       * 所有 queryKey 都不包含 workspace 维度；成员详情等少数 cache key
       * 甚至只有业务 id。不清缓存时，切班后的 30s staleTime 内可能继续展示
       * 上一班级/上一角色下加载的敏感数据。
       */
      queryClient.clear();
      /**
       * 必须重拉 `/auth/me`。
       *
       * 不重拉的话 `context` 还是上一份（可能带着降权后的 role），
       * 而请求已经不带 header → 出现最糟的组合：徽章没了、界面还是学生视角，
       * 实际却是全权。而且 `ViewAsSwitcher` 会因为 `LADDER['student']` 不存在而消失，
       * 用户连切回去的入口都找不到。
       */
      void refreshMe();
    },
    [queryClient, refreshMe],
  );

  const value = useMemo<AuthValue>(() => {
    const workspaces = context?.workspaces ?? [];
    const currentWorkspace =
      (workspaceSlug ? workspaces.find((w) => w.slug === workspaceSlug) : undefined) ??
      workspaces[0] ??
      null;
    const platform = context?.platform ?? false;
    const role = currentWorkspace?.role;

    return {
      status,
      user: context?.user ?? null,
      sessionError,
      workspaces,
      platform,
      grants: context?.grants ?? [],
      currentWorkspace,
      setWorkspace,
      viewAs,
      setViewAs,
      logout,
      refreshMe,
      login,
      adoptTokens,
      isAuthenticated: status === 'authenticated',
      canManage: Boolean(currentWorkspace?.canManage) || platform,
      canOfficer: Boolean(currentWorkspace?.canOfficer) || Boolean(currentWorkspace?.canManage) || platform,
      hasRole: (roles: readonly ExternalMemberRole[] | readonly string[]) => {
        if (platform) return true;
        if (!role) return false;
        return roles.includes(role);
      },
    };
  }, [
    context,
    status,
    sessionError,
    workspaceSlug,
    setWorkspace,
    viewAs,
    setViewAs,
    logout,
    refreshMe,
    login,
    /**
     * `adoptTokens` 是 SSO 回调后接管令牌的入口，会改 `status` 与 token。
     * 漏了它，这个 memo 会在 SSO 登录后返回旧的身份对象
     * —— 表现为「SSO 登进来了但还是未登录态，得手动刷新一次」。
     */
    adoptTokens,
  ]);

  return <AuthContextValue.Provider value={value}>{children}</AuthContextValue.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContextValue);
  if (!ctx) throw new Error('useAuth 必须在 <AuthProvider> 内使用');
  return ctx;
}

/** 常用：当前工作区 classCode（业务页面 query 参数/接口都靠它） */
export function useClassCode(): string | null {
  const { currentWorkspace } = useAuth();
  return currentWorkspace?.code ?? null;
}

export { MANAGE_ROLES };
