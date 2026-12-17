/**
 * A11 安全区内边距 / A12 键盘内边距 —— 布局相关的两个量。
 *
 * ## 为什么安全区不能只信 `env()`
 *
 * Android WebView 在**非 edge-to-edge** 模式下 `env(safe-area-inset-*)` 恒为 **0**
 * （`AndroidManifest.xml` 没有 edge-to-edge，targetSdk 34）。于是底栏会被
 * 手势导航条压住 —— 而这一点在浏览器里测不出来，只有真机才暴露。
 *
 * 所以壳内必须由桥给真实值。但桥也可能不可用（`isTrusted()` 为 false），
 * 那时**默认值不能是 0**，否则又回到被压住的状态。规格（`W-A-20` 补充表）：
 *
 * | 场景 | `--cp-safe-bottom` |
 * |---|---|
 * | 浏览器 iOS（`env()` 有值） | `env(safe-area-inset-bottom, 0px)` |
 * | Android 壳且桥可用 | 桥给的 px |
 * | Android 壳且桥不可用 | **24px 保守兜底** |
 * | 桌面 | 0px |
 */

import { callJson, hasBridge } from '../bridge';
import { host, isNativeShell } from '../host';

export interface SafeAreaInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const ZERO: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Android 壳拿不到桥时的保守兜底（手势导航条高度上限的一半，够用又不浪费） */
const ANDROID_FALLBACK_BOTTOM = 24;

/* -------------------------------------------------------------------------- */
/* 浏览器：用 1px 探针读 env() 的计算值                                        */
/* -------------------------------------------------------------------------- */

/**
 * 读 `env(safe-area-inset-*)` 的真实像素值。
 *
 * 为什么不直接用 CSS 的 `env()`：在 WebView 里它恒为 0，而我们**需要知道
 * 它到底是不是 0** 才能决定要不要用桥的值 / 兜底值。
 * 读法：造一个 1px 见方的探针 div，把四个方向分别设成对应的 `env()`，
 * 再读 `getComputedStyle` 的 padding —— 浏览器会把它解析成 px。
 */
export function readEnvInsets(): SafeAreaInsets {
  if (typeof document === 'undefined') return { ...ZERO };
  const probe = document.createElement('div');
  probe.style.cssText = [
    'position:fixed',
    'top:0',
    'left:0',
    'width:0',
    'height:0',
    'visibility:hidden',
    'pointer-events:none',
    'padding-top:env(safe-area-inset-top, 0px)',
    'padding-right:env(safe-area-inset-right, 0px)',
    'padding-bottom:env(safe-area-inset-bottom, 0px)',
    'padding-left:env(safe-area-inset-left, 0px)',
  ].join(';');
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const px = (v: string) => {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) ? Math.round(n) : 0;
  };
  const out: SafeAreaInsets = {
    top: px(cs.paddingTop),
    right: px(cs.paddingRight),
    bottom: px(cs.paddingBottom),
    left: px(cs.paddingLeft),
  };
  probe.remove();
  return out;
}

/* -------------------------------------------------------------------------- */
/* 壳：读桥                                                                    */
/* -------------------------------------------------------------------------- */

function isInsets(v: unknown): v is SafeAreaInsets {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.top === 'number' &&
    typeof o.right === 'number' &&
    typeof o.bottom === 'number' &&
    typeof o.left === 'number'
  );
}

/**
 * 取安全区。
 *
 * 壳内优先桥；桥不可用/返回乱码 → `bottom: 24` 兜底。
 * 浏览器用 `env()` 探针（iOS Safari 会给出真实值，Android Chrome 通常 0）。
 */
export function safeAreaInsets(): SafeAreaInsets {
  const h = host();

  if (isNativeShell(h.kind)) {
    if (!hasBridge()) {
      // 桥不可信 —— 保守给 bottom（`W-A-42`：绝不用 0）
      return { ...ZERO, bottom: ANDROID_FALLBACK_BOTTOM };
    }
    const fromBridge = callJson<SafeAreaInsets>('getSafeAreaInsets', ZERO, {
      validate: isInsets,
      onBad: () => {
        /* 由 probe 层的 badJsonHook 统一上报 */
      },
    });
    // 桥明确返回全 0 时，用兜底值（三键导航确实是 0，但手势导航不是；
    // 分不清时宁可多留 24px，也不要压住底栏）
    if (fromBridge.bottom === 0 && fromBridge.top === 0) {
      return { ...fromBridge, bottom: ANDROID_FALLBACK_BOTTOM };
    }
    return fromBridge;
  }

  return readEnvInsets();
}

/**
 * 把安全区写进 CSS 自定义属性，供 `styles.css` 里的 `--cp-safe-*` 使用。
 *
 * 为什么不直接在 CSS 里写 `env()`：因为壳内它恒为 0（见文件头）。
 * 统一走自定义属性，CSS 只读一处，壳内外行为一致。
 */
export function applySafeAreaVars(insets: SafeAreaInsets = safeAreaInsets()): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--cp-safe-top', `${insets.top}px`);
  root.style.setProperty('--cp-safe-right', `${insets.right}px`);
  root.style.setProperty('--cp-safe-bottom', `${insets.bottom}px`);
  root.style.setProperty('--cp-safe-left', `${insets.left}px`);
}

/* -------------------------------------------------------------------------- */
/* A12 键盘内边距                                                              */
/* -------------------------------------------------------------------------- */

/**
 * 取当前键盘高度（px）。没有键盘时返回 0。
 *
 * 算法：`innerHeight - (visualViewport.height + visualViewport.offsetTop)`。
 * 壳内 `adjustResize` 生效时这个值 ≈ 0，属正常 —— 那时由 `dvh` 负责。
 */
export function keyboardInset(): number {
  if (typeof window === 'undefined') return 0;
  const vv = window.visualViewport;
  if (!vv) return 0;
  const value = window.innerHeight - (vv.height + vv.offsetTop);
  return value > 24 ? Math.round(value) : 0;
}

/**
 * 监听键盘开合，回调高度变化。
 *
 * 只在值变化 ≥1px 时回调（壳侧 `__cpNative.keyboard` 同规则），
 * 否则 iOS 上每次滚动都会触发，性能很差。
 *
 * @returns 解绑函数
 */
export function onKeyboardChange(handler: (height: number) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const vv = window.visualViewport;
  if (!vv) return () => {};

  let last = keyboardInset();
  const emit = () => {
    const next = keyboardInset();
    if (Math.abs(next - last) < 1) return;
    last = next;
    try {
      handler(next);
    } catch {
      /* ignore */
    }
  };

  vv.addEventListener('resize', emit);
  vv.addEventListener('scroll', emit);
  return () => {
    vv.removeEventListener('resize', emit);
    vv.removeEventListener('scroll', emit);
  };
}

/** 把键盘高度写进 CSS 变量（给 sticky footer 用） */
export function applyKeyboardVar(height: number): void {
  if (typeof document === 'undefined') return;
  document.documentElement.style.setProperty('--cp-keyboard', `${Math.max(0, height)}px`);
}