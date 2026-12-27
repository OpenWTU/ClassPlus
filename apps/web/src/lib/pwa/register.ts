/**
 * PWA 注册、更新检测、安装引导。
 *
 * ## 三件互不相关的事放在一个文件里，但各有各的时机
 *
 * | 事 | 时机 | 为什么不能更早/更晚 |
 * |---|---|---|
 * | 注册 SW | 页面加载后（`load` 事件之后） | 抢首屏带宽；Safari 上早注册还会拖慢 LCP |
 * | 更新检测 | 注册后每 30s 一次的 `/version.json` 比对 + SW 的 `waiting` | 部署后旧页面必须能发现更新；**静默自动刷新**，不弹提示条 |
 * | 安装引导 | **用户完成 1 次签到 或 浏览 ≥2 个路由之后** | 首屏弹"装到桌面"是最招人烦的 PWA 反模式（`W-W-09`） |
 *
 * ## 壳内不注册
 *
 * `android_shell` 直接 return（`W-W-08`）：壳有 `clearHttpCache()` 会清
 * CacheStorage，两套缓存语义打架 → 出现"清了缓存还是旧页面"或"清完离线白屏"。
 * 壳内更新走 APK 自升级。
 */

import { host, isNativeShell } from '@/lib/capability/host';
import { resubscribePush } from '@/lib/push';

/* -------------------------------------------------------------------------- */
/* 更新事件                                                                    */
/* -------------------------------------------------------------------------- */

export type UpdateReason = 'sw-waiting' | 'build-changed';

export interface UpdateInfo {
  reason: UpdateReason;
  /** 新构建号（`build-changed` 时有；`sw-waiting` 时可能为 null） */
  build?: string | null;
}

type UpdateListener = (info: UpdateInfo) => void;

const updateListeners = new Set<UpdateListener>();
let pendingUpdate: UpdateInfo | null = null;

/**
 * 订阅"有新版本"（可选）。
 * 现在默认行为是静默自动刷新；保留订阅 API 供诊断/埋点使用，
 * 已存在待处理更新时立刻回调一次（避免订阅晚于事件而漏掉）。
 */
export function onUpdateAvailable(fn: UpdateListener): () => void {
  updateListeners.add(fn);
  if (pendingUpdate) {
    try {
      fn(pendingUpdate);
    } catch {
      /* ignore */
    }
  }
  return () => {
    updateListeners.delete(fn);
  };
}

function emitUpdate(info: UpdateInfo): void {
  pendingUpdate = info;
  for (const fn of updateListeners) {
    try {
      fn(info);
    } catch {
      /* ignore */
    }
  }
  // 现在不再显示"有新版本，刷新即可"提示条：发现更新后静默自动刷新
  scheduleSilentReload(info);
}

/* -------------------------------------------------------------------------- */
/* 注册                                                                        */
/* -------------------------------------------------------------------------- */

let registration: ServiceWorkerRegistration | null = null;
let started = false;
let swMessageBound = false;

/** 壳内、或浏览器不支持 SW → 直接不启用 */
function shouldRegister(): boolean {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  if (isNativeShell()) return false; // `W-W-08`
  // 开发期不注册：HMR 与 SW 缓存打架，改代码看不到效果最容易误判成 bug
  if (import.meta.env.DEV) return false;
  return true;
}

/**
 * 启动 PWA 层。幂等。
 *
 * 在 `main.tsx` 里渲染之后调（不阻塞首屏）。
 */
export function initPwa(): void {
  if (started) return;
  started = true;

  if (!shouldRegister()) {
    // 即使不注册 SW，也要开版本比对 —— 否则旧页面永远发现不了新部署
    startBuildWatch();
    captureInstallPrompt();
    return;
  }

  // 等 load，别抢首屏带宽
  const kick = () => {
    void registerSw();
    startBuildWatch();
    captureInstallPrompt();
  };
  if (document.readyState === 'complete') kick();
  else window.addEventListener('load', kick, { once: true });
}

async function registerSw(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', {
      // 根作用域：`/sw.js` 默认就是 `/`，显式写出来防以后挪文件时忘记
      scope: '/',
    });
    registration = reg;

    /*
      SW 在 `pushsubscriptionchange` 时会给页面 postMessage('PUSH_RESUBSCRIBE_NEEDED')。
      此前这条消息**没有接收方** —— 订阅被浏览器轮换后服务端还拿着旧 endpoint，
      推送全部被网关拒绝，界面却仍显示"已开启"。这里接住它，重新登记。
    */
    if (!swMessageBound) {
      swMessageBound = true;
      navigator.serviceWorker.addEventListener('message', (ev: MessageEvent) => {
        const data = ev.data as { type?: string } | null;
        if (data && data.type === 'PUSH_RESUBSCRIBE_NEEDED') void resubscribePush();
      });
    }

    // 已有 waiting 的 worker（上次访问时下发的）→ 立刻静默更新
    if (reg.waiting && navigator.serviceWorker.controller) {
      emitUpdate({ reason: 'sw-waiting' });
    }

    reg.addEventListener('updatefound', () => {
      const installing = reg.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          // 新 worker 装好了但有旧的在跑 → 静默接管并刷新
          emitUpdate({ reason: 'sw-waiting' });
        }
      });
    });

    // 每小时检查一次 SW 脚本本身有没有变（浏览器默认最长 24h，太慢）
    setInterval(
      () => {
        void reg.update().catch(() => {});
      },
      60 * 60 * 1000,
    );
  } catch {
    /* 注册失败不影响网页使用 */
  }
}

/* -------------------------------------------------------------------------- */
/* 静默自动更新（不弹提示条）                                                  */
/* -------------------------------------------------------------------------- */

/** 同一个目标版本最多自动刷新的间隔：防止部署中途/缓存边缘反复刷新 */
const SILENT_RELOAD_GUARD_KEY = 'cp_silent_update_guard';
const SILENT_RELOAD_COOLDOWN_MS = 60_000;
const SILENT_RELOAD_DELAY_MS = 300;

let silentReloadTimer: number | null = null;

interface SilentReloadGuard {
  target: string;
  at: number;
}

/**
 * 发现新版本后直接排一个短延时静默 reload，不显示任何横幅/弹窗/toast。
 *
 * 两次发现同一目标版本在 60 秒内只刷一次：如果部署窗口里 index.html 与
 * version.json 尚未对齐、或浏览器/壳的缓存不配合，避免进入无限刷新循环。
 * 目标版本变化（再次发版）或冷却结束会继续尝试。
 */
function scheduleSilentReload(info: UpdateInfo): void {
  if (typeof window === 'undefined') return;
  if (silentReloadTimer !== null) return;

  const target = info.reason === 'build-changed' ? `build:${info.build ?? ''}` : 'sw-waiting';
  try {
    const raw = window.sessionStorage.getItem(SILENT_RELOAD_GUARD_KEY);
    if (raw) {
      const prev = JSON.parse(raw) as Partial<SilentReloadGuard>;
      if (prev.target === target && Date.now() - (prev.at ?? 0) < SILENT_RELOAD_COOLDOWN_MS) {
        return;
      }
    }
    window.sessionStorage.setItem(
      SILENT_RELOAD_GUARD_KEY,
      JSON.stringify({ target, at: Date.now() } satisfies SilentReloadGuard),
    );
  } catch {
    /* sessionStorage 不可用（隐私模式等）时仍然执行本次静默更新 */
  }

  // 让当前调用栈里正在进行的 UI 更新先落地，再整页加载新构建
  silentReloadTimer = window.setTimeout(() => {
    silentReloadTimer = null;
    applyUpdate();
  }, SILENT_RELOAD_DELAY_MS);
}

/**
 * 应用更新（立即刷新，已改为检测到新版本自动调用，不再依赖用户点提示条）。
 *
 * `controllerchange` 会触发 reload —— 必须防循环：用 `sessionStorage` 打标记，
 * 只 reload 一次（`W-W-07`）。
 */
export function applyUpdate(): void {
  const KEY = 'cp_sw_reloaded';
  if (sessionStorage.getItem(KEY) === '1') {
    // 已经 reload 过一次还没好 → 别再转圈，硬刷
    sessionStorage.removeItem(KEY);
    window.location.reload();
    return;
  }
  sessionStorage.setItem(KEY, '1');

  const sw = navigator.serviceWorker;
  if (sw?.controller && registration?.waiting) {
    // 让 waiting 的 worker 立刻接管
    registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    sw.addEventListener(
      'controllerchange',
      () => {
        sessionStorage.removeItem(KEY);
        window.location.reload();
      },
      { once: true },
    );
    // 兜底：3 秒内 controller 没换（老浏览器不支持 SKIP_WAITING）→ 直接刷
    setTimeout(() => {
      if (sessionStorage.getItem(KEY) === '1') {
        sessionStorage.removeItem(KEY);
        window.location.reload();
      }
    }, 3000);
    return;
  }

  // 没有 SW 可换（或在壳内/不支持）→ 直接刷新
  sessionStorage.removeItem(KEY);
  window.location.reload();
}

/* -------------------------------------------------------------------------- */
/* 构建号比对（部署窗口治理，W-O-03）                                           */
/* -------------------------------------------------------------------------- */

/** 部署后的旧页面多久发现一次新版本 */
const BUILD_POLL_MS = 30_000;

let buildWatchStarted = false;

declare global {
  interface Window {
    __CP_BUILD__?: string;
  }
}

/**
 * 定时拉 `/version.json` 跟内联的 `window.__CP_BUILD__` 比对；
 * 发现构建号不同就通过 `emitUpdate` 静默自动刷新（不显示提示条）。
 *
 * 为什么不只靠 SW：
 *   · 壳内不注册 SW（`W-W-08`），这条是壳内**唯一**的更新发现手段
 *   · SW 的 `updatefound` 依赖浏览器自己的调度，最长可能几小时
 *   · 部署那一刻还开着页面的用户，会在下一次点击路由时才 404 —— 太晚
 */
function startBuildWatch(): void {
  if (buildWatchStarted || typeof window === 'undefined') return;
  buildWatchStarted = true;

  const mine = window.__CP_BUILD__;
  if (!mine) return; // 开发期没有内联构建号

  const check = async () => {
    // 离线时不查（省电，也避免把网络失败算进离线判定）
    if (navigator.onLine === false) return;
    try {
      const res = await fetch('/version.json', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { build?: string };
      if (data.build && data.build !== mine) {
        emitUpdate({ reason: 'build-changed', build: data.build });
      }
    } catch {
      /* 网络问题忽略，下次再查 */
    }
  };

  // 首次延迟 5 秒（避开首屏），之后每 30 秒
  setTimeout(() => {
    void check();
    setInterval(() => void check(), BUILD_POLL_MS);
  }, 5000);

  // 页面从后台回到前台时立刻查一次（用户切回来最可能遇到新部署）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
}

/* -------------------------------------------------------------------------- */
/* 安装引导（beforeinstallprompt）                                              */
/* -------------------------------------------------------------------------- */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const installListeners = new Set<(available: boolean) => void>();

/** 记住用户拒绝的时间；7 天内不再提（`W-W-09`） */
const DISMISS_KEY = 'cp_install_dismissed_at';
const DISMISS_DAYS = 7;

/**
 * 捕获 `beforeinstallprompt`。
 *
 * **必须 `preventDefault()`**：不拦的话 Chrome 会按自己的时机弹一个小横幅，
 * 那个时机通常在首屏 —— 正是我们要避免的。
 * 拦下来后由我们决定什么时候在哪儿展示（工作台底部卡片）。
 */
function captureInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    for (const fn of installListeners) {
      try {
        fn(true);
      } catch {
        /* ignore */
      }
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    for (const fn of installListeners) {
      try {
        fn(false);
      } catch {
        /* ignore */
      }
    }
  });
}

function installDismissed(): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) ?? 0);
    if (Number.isFinite(at) && at > 0) {
      const days = (Date.now() - at) / 86_400_000;
      if (days < DISMISS_DAYS) return true;
    }
  } catch {
    /* localStorage 不可用 → 允许弹 */
  }
  return false;
}

/** 现在能不能弹一键安装（Android/桌面 Chrome） */
export function installAvailable(): boolean {
  if (!deferredPrompt) return false;
  return !installDismissed();
}

/** 订阅安装可用性变化 */
export function onInstallAvailable(fn: (available: boolean) => void): () => void {
  installListeners.add(fn);
  try {
    fn(installAvailable());
  } catch {
    /* ignore */
  }
  return () => {
    installListeners.delete(fn);
  };
}

/** 触发安装弹窗；返回用户的选择 */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredPrompt) return 'unavailable';
  try {
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'dismissed') dismissInstall();
    deferredPrompt = null;
    return outcome;
  } catch {
    return 'unavailable';
  }
}

/** 用户说"以后再说" → 7 天内不再提 */
export function dismissInstall(): void {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
  for (const fn of installListeners) {
    try {
      fn(false);
    } catch {
      /* ignore */
    }
  }
}

/**
 * 「已浏览 ≥2 个路由」的记账。
 *
 * 由 `router.tsx` 的每次导航调用。达到阈值后 `installEligible(true)`，
 * 工作台据此决定要不要渲染安装卡片。
 */
const VISIT_KEY = 'cp_route_visits';
const VISIT_THRESHOLD = 2;

let eligible = false;
const eligibleListeners = new Set<(v: boolean) => void>();

export function noteRouteVisit(): void {
  if (eligible) return;
  try {
    const n = Number(sessionStorage.getItem(VISIT_KEY) ?? 0) + 1;
    sessionStorage.setItem(VISIT_KEY, String(n));
    if (n >= VISIT_THRESHOLD) setEligible();
  } catch {
    // sessionStorage 不可用 → 直接认为够格（宁可多提一次，也别永远不提）
    setEligible();
  }
}

/** 签到成功后调用（另一条够格路径） */
export function noteCheckinDone(): void {
  setEligible();
}

function setEligible(): void {
  if (eligible) return;
  eligible = true;
  for (const fn of eligibleListeners) {
    try {
      fn(true);
    } catch {
      /* ignore */
    }
  }
}

export function installEligible(): boolean {
  /*
   * iOS 没有 beforeinstallprompt，但同样要满足「够格 + 7 天内未拒绝」。
   * 之前组件用 `!eligible && !ios` 判断，直接绕过了浏览路由/签到阈值，
   * 导致 iOS 首屏就展示安装卡，点“以后再说”刷新后还会再弹。
   */
  return eligible && (installAvailable() || (needsIosInstallGuide() && !installDismissed()));
}

export function onInstallEligible(fn: (v: boolean) => void): () => void {
  eligibleListeners.add(fn);
  try {
    fn(installEligible());
  } catch {
    /* ignore */
  }
  return () => {
    eligibleListeners.delete(fn);
  };
}

/* -------------------------------------------------------------------------- */
/* iOS 安装指引（W-W-10）                                                       */
/* -------------------------------------------------------------------------- */

/**
 * iOS 没有 `beforeinstallprompt`，只能给图文指引。
 *
 * 判断"该不该显示指引"：iOS 系（含 iPad）且当前**不是**主屏独立运行。
 * 已安装后 `navigator.standalone` 为 true，指引自动消失。
 */
export function needsIosInstallGuide(): boolean {
  const h = host();
  if (!h.ios && h.kind !== 'ipad') return false;
  return !h.standalone;
}

/** 是否已作为独立应用运行（用于设置页回显） */
export function isInstalled(): boolean {
  return host().standalone;
}

/** 供排障：当前 SW 注册状态 */
export function swState(): { registered: boolean; waiting: boolean; controller: boolean } {
  return {
    registered: registration !== null,
    waiting: Boolean(registration?.waiting),
    controller: Boolean(typeof navigator !== 'undefined' && navigator.serviceWorker?.controller),
  };
}
