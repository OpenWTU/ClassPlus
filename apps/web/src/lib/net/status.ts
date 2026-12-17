/**
 * 网络状态 —— 比 `navigator.onLine` 靠谱一点的"到底通不通"。
 *
 * ## 为什么不能只信 `navigator.onLine`
 *
 * 它只回答"有没有网络接口"，不回答"能不能上网"。典型误报场景：
 *   · 连上校园 WiFi 但网关没给外网（宿舍最常遇到）
 *   · 连上公司/学校需要认证的 WiFi
 *   · 移动数据开了但没有流量
 *
 * 这几种情况下 `navigator.onLine === true`，用户点签到转了 8 秒圈才失败。
 *
 * 所以这里用**双判据**（`W-O-04`）：
 *   1. `!navigator.onLine` → 直接判离线
 *   2. 最近 10 秒内出现 ≥2 次 `fetch` 网络层失败（`TypeError: Failed to fetch`）
 *      → 也判离线
 *
 * 第 2 条是核心：接口连不上两次基本可以确定网真断了，
 * 而不是某个接口偶发 500。
 */

type Listener = (online: boolean) => void;

/** 网络层失败的判定窗口与阈值 */
const FAIL_WINDOW_MS = 10_000;
const FAIL_THRESHOLD = 2;

/** 网络恢复后延迟多久才隐藏提示条（避免闪烁） */
const RECOVER_DELAY_MS = 1500;

let failures: number[] = [];
let listeners = new Set<Listener>();
let current: boolean = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
let recoverTimer: ReturnType<typeof setTimeout> | null = null;
let bound = false;

/**
 * 离线时的主动探活间隔。
 *
 * 为什么必须主动探：`online` 事件只在**系统层**状态变化时触发。
 * 「连着 WiFi 但网关没通」→「网关通了」这个最常见的过程，
 * `navigator.onLine` 一直是 true，**不会触发任何事件**。
 * 靠 `api.ts` 的成功请求也不行 —— 用户可能就在离线提示条下面
 * 干等着（比如正在看已经加载出来的通知列表），一个请求都不发。
 *
 * 没有这个探活，提示条会一直挂着，用户会以为网真断了。
 */
const PROBE_INTERVAL_MS = 5000;
let probeTimer: ReturnType<typeof setInterval> | null = null;

/** 探活用的轻量接口：后端 `@Public`，不查库，几毫秒返回 */
const PROBE_URL = '/api/health';

function startProbe(): void {
  if (probeTimer) return;
  probeTimer = setInterval(() => {
    if (current !== false) {
      stopProbe();
      return;
    }
    // 探活本身失败不计数（避免自己把自己越判越离线）
    void fetch(PROBE_URL, { method: 'GET', cache: 'no-store' })
      .then((res) => {
        if (res.ok) noteNetworkSuccess();
      })
      .catch(() => {
        /* 还没通，下轮再试 */
      });
  }, PROBE_INTERVAL_MS);
}

function stopProbe(): void {
  if (!probeTimer) return;
  clearInterval(probeTimer);
  probeTimer = null;
}

function emit(next: boolean): void {
  if (next === current) return;
  current = next;
  if (next === false) startProbe();
  else stopProbe();
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      /* ignore */
    }
  }
}

/**
 * 判定当前是否离线。
 *
 * 导出给 `OfflineBanner` 与提交按钮禁用逻辑共用 ——
 * 两处必须同一个口径，否则会出现"提示条说离线但按钮还能点"。
 */
export function isOffline(): boolean {
  return current === false;
}

/** 订阅在线状态变化；返回解绑函数 */
export function onOnlineChange(fn: Listener): () => void {
  listeners.add(fn);
  bind();
  return () => {
    listeners.delete(fn);
  };
}

/**
 * 记一次网络层失败。由 `api.ts` 的 catch 调用。
 *
 * 只统计**网络层**失败：`TypeError` 且消息含 `fetch` /
 * `NetworkError` / `Load failed`（Safari）。HTTP 4xx/5xx 不算 ——
 * 那说明网是通的，只是服务端拒绝。
 */
export function noteNetworkFailure(error: unknown): void {
  if (!isNetworkError(error)) return;
  const now = Date.now();
  failures.push(now);
  failures = failures.filter((t) => now - t < FAIL_WINDOW_MS);
  if (failures.length >= FAIL_THRESHOLD) {
    emit(false);
  }
}

/** 记一次成功请求（任何 HTTP 响应都算通） */
export function noteNetworkSuccess(): void {
  failures = [];
  if (current === true) return;
  // 恢复要等一下：弱网时代理切换会有一两秒抖动
  if (recoverTimer) clearTimeout(recoverTimer);
  recoverTimer = setTimeout(() => {
    recoverTimer = null;
    emit(true);
  }, RECOVER_DELAY_MS);
}

/** 判断一个异常是不是网络层失败 */
export function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'AbortError') return false; // 主动取消，不是断网
  if (error instanceof TypeError) {
    const m = error.message || '';
    return /fetch|network|load failed/i.test(m) || m === '';
  }
  return false;
}

/** 绑定浏览器事件（幂等） */
function bind(): void {
  if (bound || typeof window === 'undefined') return;
  bound = true;

  window.addEventListener('online', () => {
    failures = [];
    noteNetworkSuccess();
  });
  window.addEventListener('offline', () => {
    emit(false);
  });

  // 首帧校准一次：navigator.onLine 为 false 时立即生效
  if (navigator.onLine === false) emit(false);
}

/** 手动启动（`main.tsx` 调，保证事件在渲染前绑好） */
export function initNetworkStatus(): void {
  bind();
}
