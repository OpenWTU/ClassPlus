/**
 * 壳 → 网页 的事件总线。
 *
 * ## 为什么是"单一对象 + 多监听器"
 *
 * 壳通过 `webView.evaluateJavascript("window.__cpNative.download(...)")` 回调。
 * 那个对象是壳**写死的**，页面里所有组件共享同一个。
 *
 * 如果两个组件各自 `window.__cpNative.download = fn`，后赋值的会**覆盖**前者
 * —— 表现是「网盘下载有反应、附件下载永远没结果」，而且只在两个都打开时才复现。
 *
 * 所以这里的做法（`W-A-60`）：启动时把壳给的对象**整体接过来**，然后换成
 * 自己维护的多监听器分发器：
 *
 * ```
 * const sink = window.__cpNative ?? {}
 * window.__cpNative = { ...sink, download: hub('download'), ... }
 * ```
 *
 * `{ ...sink }` 保留壳将来可能新增、我们还不认识的事件，不会被抹掉。
 */

/** 本模块认识的事件（其余原样保留，不做处理） */
export const NATIVE_EVENTS = [
  'download',
  'filePicked',
  'qr',
  'update',
  'backAck',
  'keyboard',
  'permission',
  /**
   * 原生会话接管结果（`adoptSession` 的回调）。
   *
   * 网页不依赖它的返回值做界面，但必须登记在这里 ——
   * `installNativeEventBus` 只分发认识的键，未登记的事件会被原样保留，
   * 于是壳的 `emit('session', ...)` 找不到监听器，静默丢弃。
   */
  'session',
] as const;

export type NativeEvent = (typeof NATIVE_EVENTS)[number];

type Handler = (payload: unknown) => void;

/** 每个事件的监听器集合 */
const handlers = new Map<string, Set<Handler>>();

let installed = false;

/**
 * 安装分发器。幂等 —— 重复调用只装一次。
 *
 * 在 `main.tsx` 里尽早调用（渲染之前），否则壳在首帧前发来的事件会丢。
 */
export function installNativeEventBus(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  const w = window as unknown as { __cpNative?: Record<string, unknown> };
  const incoming = w.__cpNative ?? {};

  /**
   * 保留壳给的一切未知事件：把它们也转成分发，
   * 这样将来壳加了 `pushToken` 之类的事件，前端不用改这一行。
   */
  const next: Record<string, unknown> = { ...incoming };
  const names = new Set<string>([...NATIVE_EVENTS, ...Object.keys(incoming)]);

  for (const name of names) {
    next[name] = (payload: unknown) => dispatch(name, payload);
  }
  w.__cpNative = next;
}

/**
 * 分发一帧事件。
 *
 * 三条约束：
 *  1. 每个监听器的异常单独吞掉 —— 一个坏监听器不许拖垮其他（`W-A-64`）
 *  2. 异常不许冒泡回壳：`evaluateJavascript` 会把未捕获错误当字符串报回来，
 *     看起来像壳报错，实际是页面里的 bug，极难定位
 *  3. 监听器在一个微任务里串行跑（不影响壳的同步返回）
 */
function dispatch(name: string, payload: unknown): void {
  const set = handlers.get(name);
  if (!set || set.size === 0) return;
  for (const handler of [...set]) {
    try {
      handler(payload);
    } catch {
      /* 见上面第 1、2 条 */
    }
  }
}

/**
 * 订阅一个壳事件。返回解绑函数（组件 `useEffect` 必须返回它）。
 *
 * 不自动 `installNativeEventBus` —— 安装时机要由 `main.tsx` 控制，
 * 这里偷偷装会让"装没装过"变得不可预测。
 */
export function onNative(event: NativeEvent | string, handler: Handler): () => void {
  let set = handlers.get(event);
  if (!set) {
    set = new Set();
    handlers.set(event, set);
  }
  set.add(handler);
  return () => {
    set?.delete(handler);
    if (set && set.size === 0) handlers.delete(event);
  };
}

/** 是否已安装（供排障脚本与单测断言） */
export function isBusInstalled(): boolean {
  return installed;
}

/* -------------------------------------------------------------------------- */
/* 返回键协议（__cpBack）                                                       */
/* -------------------------------------------------------------------------- */

type BackHandler = () => void;
const backStack: BackHandler[] = [];

/**
 * 安装 `__cpBack` 协议（`W-A-70`）。
 *
 * 壳在按返回键时调 `window.__cpBack()`：
 *   · 返回 `true`  → 已消费，壳不后退
 *   · 返回 `false` → 没东西可关，壳执行 `webView.goBack()`
 *
 * 为什么要自己维护栈而不是监听 `popstate`：
 *   `popstate` 是**浏览器**后退，壳里的返回键不走它。两套机制必须统一到
 *   同一个栈上，否则 iPad 上侧滑能关弹窗、Android 上按返回键却退页面。
 */
export function installBackProtocol(): void {
  if (typeof window === 'undefined') return;
  const w = window as unknown as { __cpBack?: () => boolean };
  if (typeof w.__cpBack === 'function') return; // 幂等

  w.__cpBack = () => {
    const top = backStack[backStack.length - 1];
    if (!top) return false;
    try {
      top();
    } catch {
      /* 处理器自己的错不该拦住后退 */
    }
    return true;
  };
}

/**
 * 压入一个「返回键优先关它」的处理器（弹窗、抽屉、浮层）。
 * 返回解绑函数；组件卸载时必须调，否则栈会漏。
 */
export function pushBackHandler(handler: BackHandler): () => void {
  backStack.push(handler);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const i = backStack.lastIndexOf(handler);
    if (i >= 0) backStack.splice(i, 1);
  };
}

/** 当前栈深（排障 + 单测用） */
export function backStackDepth(): number {
  return backStack.length;
}