/**
 * 桥调用封装 —— 所有 `window.ClassPlusNative.*` 调用必须走这里。
 *
 * 五条硬规矩（`W-A-50`~`W-A-54`），每条都是踩过坑才写下来的：
 *
 * 1. **可空**：`bridge.x?.()` + `try/catch`。壳可能没实现某个方法，
 *    也可能当前页不在信任白名单（`isTrusted()` 为 false）。
 *
 * 2. **超时**：`@JavascriptInterface` 是**同步阻塞 UI 线程**的。壳里一次
 *    卡住 = 整个页面卡住。网页侧拿不到"取消"，只能靠超时放弃等待 ——
 *    而且**不能只靠 `Promise.race`**：超时后迟到的返回值仍会跑副作用。
 *    这里用 `settled` 布尔位闸住（照 `features/checkin/geo.ts` 的 `finish/guard`）。
 *
 * 3. **有 fallback**：桥失败/超时/抛异常后自动走网页路径，业务层不写 `if`。
 *
 * 4. **JSON 安全解析**：桥返回字符串（`appInfo(): string` 这类）。`JSON.parse`
 *    必须包 try/catch，并且**校验形状**。桩返回 `'{bad json'` 时不许抛到业务层。
 *
 * 5. **不在渲染路径调**：`getCapabilities()` 里不许读桥。能力探测走
 *    `probe.ts` 的一次性缓存。
 */

import { trustedBridge } from './host';
import type { RawNativeBridge } from './host';
import { installNativeEventBus, onNative } from './events';

/** 桥存在且可信 */
export function hasBridge(): boolean {
  return trustedBridge() !== null;
}

/** 取桥对象（可能为 null，调用方必须判空） */
export function bridge(): RawNativeBridge | null {
  return trustedBridge();
}

/* -------------------------------------------------------------------------- */
/* 同步调用                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 同步调用桥方法，失败返回 `fallback`。
 *
 * 只用于「调用即返回」的方法（`appInfo` / `calendarStatus` / `isRealtimeEnabled`…）。
 * 异步方法（`downloadFile` / `pickFile`）走 `events.ts`。
 */
export function callSync<T>(method: string, fallback: T, ...args: unknown[]): T {
  const b = bridge();
  if (!b) return fallback;
  const fn = b[method];
  if (typeof fn !== 'function') return fallback;
  try {
    const raw = (fn as (...a: unknown[]) => unknown).apply(b, args);
    return raw === undefined || raw === null ? fallback : (raw as T);
  } catch {
    return fallback;
  }
}

/** 同步调用布尔方法（壳侧约定：失败/无权限一律返回 false，不抛） */
export function callBool(method: string, ...args: unknown[]): boolean {
  return callSync<boolean>(method, false, ...args) === true;
}

/** 同步调用字符串方法 */
export function callString(method: string, fallback = '', ...args: unknown[]): string {
  const v = callSync<string>(method, fallback, ...args);
  return typeof v === 'string' ? v : fallback;
}

/* -------------------------------------------------------------------------- */
/* JSON 安全解析                                                               */
/* -------------------------------------------------------------------------- */

/** 解析失败的归一化结果；`raw` 只保留前 200 字符用于上报 */
export interface ParseFailure {
  ok: false;
  method: string;
  reason: 'empty' | 'not-json' | 'bad-shape';
  raw: string;
}

export type ParseResult<T> = { ok: true; value: T } | ParseFailure;

function preview(raw: unknown): string {
  try {
    return String(raw ?? '').slice(0, 200);
  } catch {
    return '';
  }
}

/**
 * 解析桥返回的 JSON 字符串。
 *
 * @param validate 形状校验；返回 `false` 视为失败。
 *                 这一步不能省 —— `JSON.parse('null')`、`JSON.parse('{}')` 都能成功，
 *                 但业务拿去读字段就崩了。
 */
export function parseBridgeJson<T>(
  method: string,
  raw: unknown,
  validate?: (v: unknown) => v is T,
): ParseResult<T> {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return { ok: false, method, reason: 'empty', raw: preview(raw) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, method, reason: 'not-json', raw: preview(text) };
  }
  if (validate && !validate(parsed)) {
    return { ok: false, method, reason: 'bad-shape', raw: preview(text) };
  }
  return { ok: true, value: parsed as T };
}

/** 便捷：调用 + 解析，失败一律返回 `fallback`（同时把失败交给 `onBad`） */
export function callJson<T>(
  method: string,
  fallback: T,
  opts: { validate?: (v: unknown) => v is T; onBad?: (f: ParseFailure) => void } = {},
): T {
  const raw = callSync<unknown>(method, null);
  if (raw === null) return fallback;
  const parsed = parseBridgeJson<T>(method, raw, opts.validate);
  if (!parsed.ok) {
    try {
      opts.onBad?.(parsed);
    } catch {
      /* 上报本身不许再抛 */
    }
    return fallback;
  }
  return parsed.value;
}

/* -------------------------------------------------------------------------- */
/* 异步调用（带超时 + settled 闸）                                              */
/* -------------------------------------------------------------------------- */

/** 一次异步桥调用的句柄 */
export interface BridgeCall<T> {
  /** 等待结果；超时/失败 resolve 成 `fallback`，**永不 reject** */
  result: Promise<T>;
  /** 放弃等待（组件卸载时调，避免迟到回调改状态） */
  cancel: () => void;
}

/**
 * 发起一次异步桥调用，等 `__cpNative.<event>` 回调。
 *
 * @param event   回调事件名（`download` / `filePicked` / `qr` / `update`）
 * @param timeoutMs 超时；到点 resolve fallback 并**作废**后续回调
 * @param invoke  真正触发壳动作（通常是 `bridge.xxx(reqId, ...)`）
 * @param pick    从事件 payload 里取本调用的结果；返回 `undefined` 表示"这条不是我的"
 *
 * ## 为什么用 `settled` 布尔位而不是 `Promise.race`
 *
 * `Promise.race([p, timeout])` 在超时后，`p` 仍然会 resolve —— 如果它的 `.then`
 * 里有 `setState`，就会在超时之后**再改一次** UI。表现是"提示失败之后又跳成功"。
 * 这里用一个布尔位在入口处闸住，迟到的结果直接丢。
 */
export function callAsync<T>(
  event: string,
  timeoutMs: number,
  invoke: (reqId: string) => void,
  pick: (payload: unknown, reqId: string) => T | undefined,
  fallback: T,
): BridgeCall<T> {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let resolveFn: (v: T) => void = () => {};
  let unlisten = () => {};

  const settle = (value: T) => {
    if (settled) return;
    settled = true;
    unlisten();
    if (timer) clearTimeout(timer);
    timer = null;
    resolveFn(value);
  };

  const result = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });

  const reqId = newReqId();

  /*
   * 必须挂在事件总线的多监听器分发器上，而不是直接覆盖 window.__cpNative[event]。
   * 直接覆盖会带来两个问题：
   *   · 同时下载/选文件时后一次调用会顶掉前一次监听，前一次只能等超时；
   *   · 回调触发后不恢复原函数，下一次同事件永远收不到（“第一次能用”）。
   * pick 返回 undefined 表示事件属于别的 reqId，监听保持不动继续等自己的。
   */
  installNativeEventBus();
  unlisten = onNative(event, (payload) => {
    if (settled) return;
    let picked: T | undefined;
    try {
      picked = pick(payload, reqId);
    } catch {
      picked = undefined;
    }
    if (picked === undefined) return; // 不是本次调用的结果
    settle(picked);
  });

  timer = setTimeout(() => settle(fallback), Math.max(1, timeoutMs));

  try {
    invoke(reqId);
  } catch {
    settle(fallback);
  }

  return {
    result,
    cancel: () => {
      if (settled) return;
      settled = true;
      unlisten();
      if (timer) clearTimeout(timer);
      timer = null;
      // 让 await result 的调用方也能退出
      resolveFn(fallback);
    },
  };
}

/* -------------------------------------------------------------------------- */
/* reqId                                                                       */
/* -------------------------------------------------------------------------- */

let seq = 0;

/**
 * 生成请求 id。
 *
 * 必须每请求唯一：同时点「网盘下载」和「附件下载」时，两个结果要靠 reqId 区分，
 * 否则会串（`W-A-61`）。
 */
export function newReqId(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
      return crypto.randomUUID();
    }
  } catch {
    /* 老浏览器 / 非安全上下文 */
  }
  seq += 1;
  return `${Date.now().toString(36)}-${seq.toString(36)}`;
}
