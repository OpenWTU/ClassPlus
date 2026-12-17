/**
 * 能力探测 —— 「这个能力在这台设备上能不能用」的唯一来源。
 *
 * ## 为什么不用版本号猜
 *
 * 版本号会说谎：灰度期间同一版本号可能配了不同后端；OEM 定制 WebView 会
 * 改行为；iOS 各小版本对同一 API 的支持也常有差异。所以一律用
 *   · **P**resence：`typeof x === 'function'` / `'x' in navigator`
 *   · **C**all-and-catch：调用一次并吞异常
 *   · **E**vent/Async：`permissions.query` / `display-mode`
 * 三种方式之一实测。
 *
 * ## 为什么要「默认能力假设表」
 *
 * 探测里有异步部分（`permissions.query`）。如果首屏按"未探测完"渲染，
 * 用户会看到按钮先出现再消失 —— 比慢一点更糟。
 * 所以每种宿主有一张**静态假设表**（`W-A-04`），探测完成前先按它回答。
 */

import { host, isNativeApp } from './host';
import { hasBridge } from './bridge';
import type { HostKind } from './host';

/* -------------------------------------------------------------------------- */
/* 类型                                                                        */
/* -------------------------------------------------------------------------- */

/** 单项能力的支持程度 */
export type Support =
  | 'yes' // 完整可用
  | 'partial' // 可用但有已知缺陷（调用方要选替代路径）
  | 'no'; // 不可用

export interface Supports {
  camera: Support;
  torch: Support;
  geo: Support;
  filePick: Support;
  download: Support;
  notify: Support;
  calendar: Support;
  update: Support;
  keepAwake: Support;
  externalLink: Support;
  safeArea: Support;
  keyboardInset: Support;
  backKey: Support;
  deviceInfo: Support;
  report: Support;
  push: Support;
}

/** 探测结果 + 元信息 */
export interface CapabilitySnapshot extends Supports {
  /** 判定时的宿主（快照，与 `host()` 一致） */
  hostKind: HostKind;
  /** 探测是否已完成（false = 当前返回的是假设表） */
  probed: boolean;
  /** 探测耗时（ms），用于 `W-A-08` 的性能断言 */
  elapsedMs: number;
}

/* -------------------------------------------------------------------------- */
/* 宿主假设表                                                                  */
/* -------------------------------------------------------------------------- */

const NO: Support = 'no';
const YES: Support = 'yes';
const PART: Support = 'partial';

/**
 * 每种宿主的**静态**能力假设。
 *
 * 依据是 `docs/mobile/06-req-web.md` §3 的 60 格矩阵 —— 这里不重复推导，
 * 只做一件事：把矩阵翻译成查表。
 *
 * 几处值得解释的：
 *   · `ios_pwa` / `ios_safari` 的 `download: 'partial'`
 *     —— `blob + a[download]` 在 iOS 上长期有缺陷（standalone 下更明显），
 *        所以走了服务端直链之后才算可用；直链是主路径，故标 partial 而不是 no。
 *   · `wechat` 的 `camera: 'no'`
 *     —— 微信 Android 的 X5 内核里 `getUserMedia` 基本不可用；硬试会让用户
 *        对着黑屏等 3 秒。直接给「手动输入 / 让班委代签」。
 *   · `iosVersion < 16.4` 的 `push: 'no'`
 *     —— Web Push 要求 16.4+ 且必须已添加到主屏。
 *   · 所有非壳宿主的 `calendar: 'no'`
 *     —— Safari/WKWebView/Chrome 都没有日历写入 API，只有 Android 的
 *        `CalendarContract`（原生）。这是硬约束，不是没做。
 *   · `externalLink` 在壳内是 `partial`
 *     —— 壳需要 `openExternal` 才不白屏（`tel:` 会 `ERR_UNKNOWN_URL_SCHEME`），
 *        而旧壳没有这个方法。
 */
function assumptionFor(kind: HostKind, iosVersion: number): Supports {
  const pushOk = iosVersion === 0 || iosVersion >= 16.4;

  switch (kind) {
    case 'android_shell':
      return {
        camera: YES,
        torch: YES,
        geo: YES,
        filePick: YES,
        download: YES,
        notify: YES,
        calendar: YES,
        update: YES,
        keepAwake: YES,
        externalLink: PART,
        safeArea: YES,
        keyboardInset: YES,
        backKey: YES,
        deviceInfo: YES,
        report: YES,
        push: NO, // 壳内不注册 SW，通知走前台服务/轮询
      };

    case 'harmony_shell':
      /*
        鸿蒙壳的假设与 Android 壳**只差两项**，其余一律按"有能力"给：
          · `calendar: NO`  —— 鸿蒙没有 CalendarContract，壳也写不进系统日历
          · `push: NO`      —— Push Kit 未接入前不注册 SW（ArkWeb 不支持 Web Push）
        深链、返回键、安全区、保活都由 ArkWeb + 桥提供，得上 YES。
      */
      return {
        camera: YES,
        torch: YES,
        geo: YES,
        filePick: YES,
        download: YES,
        notify: YES,
        calendar: NO,
        update: YES,
        keepAwake: YES,
        externalLink: PART,
        safeArea: YES,
        keyboardInset: YES,
        backKey: YES,
        deviceInfo: YES,
        report: YES,
        push: NO,
      };

    case 'wechat':
      return {
        camera: NO, // X5 内核 getUserMedia 基本不可用
        torch: NO,
        geo: PART, // 能用，但常被微信自己的权限层截断
        filePick: PART, // 能选文件，但相册/拍照行为受微信控制
        download: NO, // 微信拦外部下载
        notify: NO,
        calendar: NO,
        update: NO,
        keepAwake: NO,
        externalLink: PART, // 只能引导「在浏览器打开」
        safeArea: YES,
        keyboardInset: YES,
        backKey: NO,
        deviceInfo: YES,
        report: YES,
        push: NO,
      };

    case 'ios_pwa':
      return {
        camera: YES, // iOS 14.3+ WKWebView 支持 getUserMedia
        torch: NO, // Safari 无 torch 能力查询
        geo: YES,
        filePick: YES,
        download: PART,
        notify: NO, // 用 Web Push，见 push
        calendar: NO,
        update: NO, // 靠 SW 版本嗅探，不是"应用内更新"
        keepAwake: YES, // Safari 16.4+ 有 Wake Lock
        externalLink: YES,
        safeArea: YES,
        keyboardInset: YES,
        backKey: NO,
        deviceInfo: YES,
        report: YES,
        push: pushOk ? YES : NO,
      };

    case 'ios_safari':
      return {
        camera: YES,
        torch: NO,
        geo: YES,
        filePick: YES,
        download: PART,
        notify: NO,
        calendar: NO,
        update: NO,
        keepAwake: YES,
        externalLink: YES,
        safeArea: YES,
        keyboardInset: YES,
        backKey: NO,
        deviceInfo: YES,
        report: YES,
        push: NO, // 裸开 Safari 不能收 Web Push，必须先加主屏
      };

    case 'ipad':
      return {
        camera: YES,
        torch: NO,
        geo: YES,
        filePick: YES,
        download: PART,
        notify: NO,
        calendar: NO,
        update: NO,
        keepAwake: YES,
        externalLink: YES,
        safeArea: YES,
        keyboardInset: YES,
        backKey: NO,
        deviceInfo: YES,
        report: YES,
        push: pushOk ? YES : NO,
      };

    case 'android_browser':
      return {
        camera: YES,
        torch: YES,
        geo: YES,
        filePick: YES,
        download: YES,
        notify: YES, // 走 Web Push / Notification API
        calendar: NO,
        update: NO,
        keepAwake: YES,
        externalLink: YES,
        safeArea: YES,
        keyboardInset: YES,
        backKey: NO,
        deviceInfo: YES,
        report: YES,
        push: YES,
      };

    case 'desktop':
    default:
      return {
        camera: YES, // 有摄像头就能用，实际不可用时首次调用会 catch
        torch: NO,
        geo: PART, // 桌面定位靠 WiFi/基站，精度差
        filePick: YES,
        download: YES,
        notify: YES,
        calendar: NO,
        update: NO,
        keepAwake: YES,
        externalLink: YES,
        safeArea: YES,
        keyboardInset: YES,
        backKey: NO,
        deviceInfo: YES,
        report: YES,
        push: YES,
      };
  }
}

/* -------------------------------------------------------------------------- */
/* 实测                                                                        */
/* -------------------------------------------------------------------------- */

function inSecure(): boolean {
  if (typeof window === 'undefined') return false;
  // localhost 也算安全上下文，但 isSecureContext 已经覆盖了
  return window.isSecureContext === true;
}

function hasFn(obj: unknown, key: string): boolean {
  if (!obj) return false;
  return typeof (obj as Record<string, unknown>)[key] === 'function';
}

/**
 * 同步实测。**不读桥**（桥的可用性由 `hasBridge()` 单独表达），
 * 只测 Web API —— 桥存在与否是宿主判定的事。
 *
 * 异步部分（`permissions.query`）不在这里做：它不改变"能不能用"，
 * 只改变"现在让不让用"，属于 `caps/geo.ts` 的运行时问题。
 */
function measure(assumed: Supports): Supports {
  const out = { ...assumed };
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const secure = inSecure();

  // A1 相机：存在性 + 安全上下文。真正的可用性由首次调用 catch 决定。
  out.camera =
    hasFn(nav?.mediaDevices, 'getUserMedia') && secure
      ? assumed.camera === 'no'
        ? NO // 假设表说不行（如微信）就保持不行 —— 别跟 X5 硬碰
        : YES
      : NO;

  // A2 手电筒：只有相机可用时才谈得上；具体能不能用要等相机启动后查 track
  out.torch = out.camera !== 'no' ? assumed.torch : NO;

  // A3 定位
  const hasGeo = Boolean(nav && 'geolocation' in nav) && secure;
  out.geo = hasGeo ? assumed.geo : NO;

  // A4 文件选择：`input.click` 恒存在，改测 File/DataTransfer
  out.filePick =
    typeof window !== 'undefined' && 'File' in window && 'DataTransfer' in window
      ? assumed.filePick
      : NO;

  // A5 下载：`a.download` 支持度
  let anchorDownload = false;
  try {
    anchorDownload = typeof document !== 'undefined' && 'download' in document.createElement('a');
  } catch {
    anchorDownload = false;
  }
  if (assumed.download !== 'no') {
    // 壳内即使 `a.download` 被支持也是假的（WebView 静默失败），必须靠桥
    if (isNativeApp()) out.download = hasBridge() ? YES : NO;
    else out.download = anchorDownload ? assumed.download : NO;
  }

  // A6 通知（浏览器侧）
  const hasNotification =
    typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator;
  if (assumed.notify !== 'no' && !isNativeApp()) {
    out.notify = hasNotification ? YES : NO;
  } else if (isNativeApp()) {
    out.notify = hasBridge() ? YES : NO;
  }

  // A7 日历：只有壳能做到（CalendarContract）
  out.calendar = isNativeApp() && hasBridge() ? assumed.calendar : NO;

  // A8 应用内更新：只有壳且桥有 checkUpdate
  out.update = isNativeApp() && hasBridge() ? assumed.update : NO;

  // A9 保持常亮
  const hasWakeLock = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  out.keepAwake = isNativeApp() && hasBridge() ? assumed.keepAwake : hasWakeLock ? YES : NO;

  // A10 外链：浏览器恒可用；壳内要 openExternal
  out.externalLink = isNativeApp() ? (hasBridge() ? PART : NO) : YES;

  // A11 安全区：浏览器靠 env()，壳内靠桥
  out.safeArea = YES; // 两种路径都有兜底（见 caps/layout.ts），永远不为 no

  // A12 键盘内边距
  out.keyboardInset = typeof window !== 'undefined' && 'visualViewport' in window ? YES : NO;

  // A13 返回键：壳内握手；浏览器用 popstate
  out.backKey = isNativeApp() ? (hasBridge() ? YES : NO) : PART;

  // A14 设备信息：壳内桥；浏览器用 deviceKey/deviceId
  out.deviceInfo = YES;

  // A15 上报
  out.report =
    typeof navigator !== 'undefined' && ('sendBeacon' in navigator || hasFn(window, 'fetch'))
      ? YES
      : NO;

  // A16 Web Push：主屏 PWA + ≥16.4（iOS）；Android/桌面 Chrome 也可
  const hasPushApi =
    typeof window !== 'undefined' && 'PushManager' in window && 'serviceWorker' in navigator;
  out.push = assumed.push !== 'no' && hasPushApi ? assumed.push : NO;

  return out;
}

/* -------------------------------------------------------------------------- */
/* 缓存                                                                        */
/* -------------------------------------------------------------------------- */

let snapshot: CapabilitySnapshot | null = null;

/** 极简上报钩子：能力层不直接依赖 diag 模块，避免循环引用 */
let badJsonHook: ((info: { method: string; reason: string; raw: string }) => void) | null = null;

export function setBridgeBadJsonHook(
  fn: (info: { method: string; reason: string; raw: string }) => void,
): void {
  badJsonHook = fn;
}

export function reportBridgeBadJson(info: { method: string; reason: string; raw: string }): void {
  try {
    badJsonHook?.(info);
  } catch {
    /* ignore */
  }
}

/**
 * 取能力快照。首次调用做一次实测并冻结。
 *
 * 同步、无 IO，实测部分只有几个 `typeof` 与 `in` 判断 ——
 * 实测耗时在低端机上 < 1ms，满足 `W-A-08` 的 15ms 预算。
 */
export function capabilities(): CapabilitySnapshot {
  if (snapshot) return snapshot;
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const h = host();
  const assumed = assumptionFor(h.kind, h.iosVersion);
  const measured = measure(assumed);
  const t1 = typeof performance !== 'undefined' ? performance.now() : 0;
  snapshot = Object.freeze({
    ...measured,
    hostKind: h.kind,
    probed: true,
    elapsedMs: Math.round((t1 - t0) * 100) / 100,
  }) as CapabilitySnapshot;
  return snapshot;
}

/**
 * 桥晚注入时刷新能力表（由 `bridgeReady` 触发）。
 * 业务代码不许调。
 */
export function refreshCapabilities(): CapabilitySnapshot {
  snapshot = null;
  return capabilities();
}

/** 便捷判定 */
export function supports(cap: keyof Supports): boolean {
  return capabilities()[cap] !== 'no';
}