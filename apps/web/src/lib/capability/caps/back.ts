/**
 * A13 返回键拦截。
 *
 * ## 两套机制，一个栈
 *
 * | 场景 | 谁触发 | 机制 |
 * |---|---|---|
 * | Android 壳按物理/手势返回 | 壳 | `window.__cpBack()` 同步问页面 |
 * | 浏览器 / iPad 侧滑后退 | 浏览器 | `popstate` |
 *
 * 只实现壳那条：iPad 上侧滑就会**直接退页面**（弹窗还开着，输入全丢）。
 * 只实现 `popstate`：Android 壳里按返回键根本不经过浏览器，弹窗关不掉。
 *
 * 所以两条路都归到 `events.ts` 的同一个 `backStack`。
 *
 * ## 浏览器侧为什么要动 history
 *
 * `popstate` 只在**真的发生了导航**时才触发 —— 弹窗打开时 URL 没变，
 * 浏览器会把用户直接退到上一页。所以打开弹窗时要主动 `pushState` 一个哨兵，
 * 让"后退"先落到哨兵上。
 *
 * ## 三条容易写错的边界（这里都处理了）
 *
 * 1. **popstate 里不能再 pushState** —— 那会一边消费哨兵一边补一个，
 *    用户按十次后退页面纹丝不动，像卡死。
 * 2. **程序性 history.back() 会再触发一次 popstate** —— 关闭弹窗后释放哨兵时
 *    必须打标记跳过，否则会被当成"用户又按了一次后退"而继续往下退。
 * 3. **多弹窗叠加** —— 只在栈从 0→1 时压一次哨兵，全都关了才释放。
 */

import { isNativeShell } from '../host';
import { backStackDepth, installBackProtocol, pushBackHandler } from '../events';

/** 当前压了几层哨兵（正常情况下只会是 0 或 1） */
let sentinelDepth = 0;

/** 正在进行程序性后退 —— popstate 里看到它要跳过 */
let programmaticBack = false;

/**
 * 注册一个「返回时优先关它」的处理器。
 *
 * 用法（组件内）：
 * ```tsx
 * useEffect(() => {
 *   if (!open) return;
 *   return caps.back.register(() => onOpenChange(false));
 * }, [open, onOpenChange]);
 * ```
 */
export function registerBackHandler(handler: () => void): () => void {
  installBackProtocol();
  const release = pushBackHandler(handler);
  ensureSentinel();
  return () => {
    release();
    // 全站弹窗都关完了才释放哨兵（多弹窗叠加时不能提前放）
    if (backStackDepth() === 0) releaseSentinel();
  };
}

/**
 * 压一层 history 哨兵，让浏览器「后退」先被我们接住。
 *
 * 壳内不压：壳的返回键不走 history，多压一层会让"按返回键退出"
 * 需要按两次（第一次只消耗哨兵，视觉上像没反应）。
 */
function ensureSentinel(): void {
  if (sentinelDepth > 0) return;
  if (isNativeShell()) return;
  try {
    window.history.pushState({ __cpBackSentinel: true }, '');
    sentinelDepth = 1;
  } catch {
    /* 某些内嵌浏览器禁止 pushState → 退化为「只能点关闭按钮」 */
  }
}

/**
 * 释放哨兵：把多压的那一层退掉。
 *
 * 用 `history.back()` 而不是 `replaceState` —— 因为目的就是回到
 * 压哨兵之前的 URL 与历史位置。
 */
function releaseSentinel(): void {
  if (sentinelDepth === 0) return;
  sentinelDepth = 0;
  try {
    programmaticBack = true;
    window.history.back();
  } catch {
    programmaticBack = false;
  }
}

let popstateBound = false;

/**
 * 绑定 `popstate` → 让栈顶处理器消费。幂等，`initCapabilityLayer` 调一次。
 */
export function installBrowserBack(): void {
  if (popstateBound || typeof window === 'undefined') return;
  if (isNativeShell()) return; // 壳走 __cpBack
  popstateBound = true;

  window.addEventListener('popstate', () => {
    /**
     * ① 程序性后退（我们自己释放哨兵） → 跳过，别当成用户操作。
     *    不跳过的话：关弹窗 → history.back() → popstate → 栈已空但会再退一步。
     */
    if (programmaticBack) {
      programmaticBack = false;
      return;
    }

    /**
     * ② 用户按后退 / 侧滑。
     *
     * 这里**不能**再 pushState 补哨兵 —— 哨兵已经被浏览器消耗掉了，
     * 我们只是把记账同步一下。否则用户连按后退页面永远退不动。
     */
    if (sentinelDepth > 0) sentinelDepth = 0;

    // ③ 栈空 → 有弹窗但处理器没注册（理论上不该发生），交给浏览器正常后退
    const depth = backStackDepth();
    if (depth === 0) return;

    const consumed = (() => {
      try {
        const fn = (window as unknown as { __cpBack?: () => boolean }).__cpBack;
        return typeof fn === 'function' ? fn() : false;
      } catch {
        return false;
      }
    })();

    /**
     * 消费成功但还有别的弹窗开着 → 补一层哨兵继续拦住后退
     * （多弹窗场景：关掉最上面那个，不该让页面跟着退）。
     */
    if (consumed && backStackDepth() > 0 && sentinelDepth === 0) {
      try {
        window.history.pushState({ __cpBackSentinel: true }, '');
        sentinelDepth = 1;
      } catch {
        /* ignore */
      }
    }
  });
}

/** 当前是否有弹窗占着返回键（供测试断言） */
export function hasBackHandler(): boolean {
  return backStackDepth() > 0;
}

/** 当前压了几层哨兵（排障用） */
export function sentinelState(): { depth: number; programmatic: boolean } {
  return { depth: sentinelDepth, programmatic: programmaticBack };
}