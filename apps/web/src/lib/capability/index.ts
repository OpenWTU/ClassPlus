/**
 * 能力门面 —— 业务组件的**唯一**对外出口。
 *
 * ## 铁律
 *
 * ```
 * grep -rn "isIOS\|isAndroid\|MicroMessenger\|display-mode\|ClassPlusNative" \
 *   src --include=*.tsx
 * ```
 * 在 `src/lib/capability/` **之外必须 0 命中**。
 *
 * 业务代码只允许这样写：
 * ```tsx
 * import { caps } from '@/lib/capability';
 * if (!caps.download.supported) { ... }
 * const r = caps.download.run(url, name);
 * ```
 *
 * 不许写：
 * ```tsx
 * if (/iPhone/.test(navigator.userAgent)) { ... }   // ❌ 打回
 * ```
 *
 * 为什么这么严：宿主是 **7 种**（Android 壳 / 微信 / iOS 主屏 / iOS 裸开 /
 * iPad / Android 浏览器 / 桌面），任何一处宿主特判都要在 7 个分支上保持正确。
 * 允许业务层写，等于让这个矩阵在 20 个文件里各写一遍 —— 必然走形。
 *
 * ## 调用时机的硬约束
 *
 * `W-A-54`：桥调用**不得**发生在渲染路径里（组件 render 体、`useMemo`、`map`）。
 * 只允许在：① 用户手势处理器 ② `useEffect`（一次）③ 事件回调。
 * 原因：`@JavascriptInterface` 同步阻塞 UI 线程，在 render 里调 = 每次重渲染都阻塞一帧。
 */

import { callBool } from './bridge';
import { capabilities, setBridgeBadJsonHook, supports } from './probe';
import type { CapabilitySnapshot, Support, Supports } from './probe';
import { host, isNativeApp } from './host';
import type { HostInfo, HostKind } from './host';
import { installNativeEventBus, installBackProtocol } from './events';
import * as cameraCap from './caps/camera';
import * as geoCap from './caps/geo';
import * as fileCap from './caps/file';
import * as layoutCap from './caps/layout';
import * as backCap from './caps/back';
import * as miscCap from './caps/misc';
import * as sessionCap from './caps/session';
import * as qrCap from './caps/qr';

/* -------------------------------------------------------------------------- */
/* 门面                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 能力门面。
 *
 * 每一项都是 `{ supported, ...动作 }` 的形状 —— 业务层先问 `supported`，
 * 再决定要不要调用 `run`。这样"不支持时用户看到什么"这件事被强制想清楚，
 * 而不是 `try { ... } catch { alert('出错了') }`。
 */
export const caps = {
  /* ---- 元信息 ---- */
  /** 当前能力快照（同步，已缓存） */
  get snapshot(): CapabilitySnapshot {
    return capabilities();
  },
  /** 宿主信息（同步，已冻结） */
  get host(): HostInfo {
    return host();
  },
  /** 宿主种类（给少数确实需要分支的 UI，如设置页） */
  get hostKind(): HostKind {
    return host().kind;
  },
  /** 是否在可信壳内 */
  get native(): boolean {
    return isNativeApp();
  },
  /** 单项是否可用 */
  supports,

  /* ---- A1 / A2 相机 ---- */
  camera: {
    get supported() {
      return supports('camera');
    },
    /** 该不该试；不该试时给替代路径文案 */
    decide: cameraCap.cameraDecision,
    /** 连续失败多少次后提示 */
    retryHint: cameraCap.SCAN_RETRY_HINT,
    retryThreshold: cameraCap.SCAN_RETRY_THRESHOLD,
  },

  /* ---- A3 定位 ---- */
  geo: {
    get supported() {
      return supports('geo');
    },
    unsupported: geoCap.geoUnsupported,
    denied: geoCap.geoDeniedGuidance,
    openSettings: geoCap.openLocationSettings,
    accuracy: {
      good: geoCap.ACCURACY_GOOD_M,
      fair: geoCap.ACCURACY_FAIR_M,
    },
  },

  /* ---- A4 / A5 文件 ---- */
  file: {
    get pickSupported() {
      return supports('filePick');
    },
    get downloadSupported() {
      return supports('download');
    },
    /** 下载：桥 → 直链 → 指引，三档自动降级 */
    download: fileCap.download,
    /** 原生选择器（壳内且桥有为；否则 null，调用方退回 <input>） */
    pickNative: fileCap.pickFileNative,
    pickInput: fileCap.pickFileViaInput,
    hasNativePicker: fileCap.hasNativePicker,
  },

  /* ---- A6~A10 其余系统能力 ---- */
  externalLink: {
    get supported() {
      return supports('externalLink');
    },
    open: miscCap.openExternal,
    isSystemScheme: miscCap.isSystemScheme,
  },

  keepAwake: {
    get supported() {
      return supports('keepAwake');
    },
    set: miscCap.keepAwake,
  },

  deviceInfo: miscCap.deviceInfo,

  notify: {
    get supported() {
      return supports('notify');
    },
    state: miscCap.notifyState,
    request: miscCap.requestNotification,
  },
  /**
   * 打卡后的环境指纹采集（仅 Android 壳生效）。
   * 辅助数据：发出去就不管，失败不影响签到。
   */
  env: {
    sample: miscCap.sampleEnv,
  },

  /** 触觉反馈（仅 Android 壳；无马达时静默） */
  haptic: miscCap.haptic,

  /**
   * 壳的外观同步（仅 Android 壳）。
   *
   * 单独一个分组，是为了让 `lib/theme.tsx` 不必直接摸 `ClassPlusNative`。
   * 判定统一走本文件里的 `bridge()`（含 isTrusted + bridgeVersion）。
   */
  shell: {
    /** 同步系统状态栏/导航栏的亮暗。桥不可信时静默无效 */
    setColorScheme(dark: boolean): boolean {
      return callBool('setColorScheme', dark);
    },
  },

  /** 后台可靠性诊断（仅 Android 壳） */
  diag: {
    background: miscCap.backgroundDiag,
  },

  calendar: {
    get supported() {
      return supports('calendar');
    },
    state: miscCap.calendarState,
    setEnabled: miscCap.setCalendarEnabled,
    sync: miscCap.syncCalendar,
  },

  update: {
    get supported() {
      return supports('update');
    },
    check: miscCap.checkUpdate,
    appInfo: miscCap.appInfo,
    bridgeVersion: miscCap.bridgeVersion,
  },

  push: {
    get supported() {
      return supports('push');
    },
  },

  report: miscCap.report,
  openSettings: miscCap.openSettings,

  /* ---- v1.4 原生分享 / 亮度 / 桌面小组件即时刷新 ---- */
  share: {
    text: miscCap.shareText,
  },
  display: {
    setBrightness: miscCap.setScreenBrightness,
  },
  widgets: {
    refreshNow: miscCap.refreshWidgetsNow,
  },

  /* ---- A11 / A12 布局 ---- */
  layout: {
    safeAreaInsets: layoutCap.safeAreaInsets,
    applySafeArea: layoutCap.applySafeAreaVars,
    keyboardInset: layoutCap.keyboardInset,
    onKeyboardChange: layoutCap.onKeyboardChange,
    applyKeyboard: layoutCap.applyKeyboardVar,
  },

  /* ---- 原生 WeChatQRCode 扫码（壳 BRIDGE_VERSION >= 3） ---- */
  qr: {
    get supported() {
      return qrCap.nativeQrSupported();
    },
    start: qrCap.startNativeQrScan,
    stop: qrCap.stopNativeQrScan,
    onResult: qrCap.onNativeQrEvent,
    feedback: qrCap.sendNativeQrFeedback,
  },

  /* ---- 原生会话接管（后台轮询/通知的前提） ---- */
  session: {
    adopt: sessionCap.adoptSession,
    rebuild: sessionCap.rebuildSession,
    has: sessionCap.hasNativeSession,
    clear: sessionCap.clearNativeSession,
  },

  /* ---- A13 返回键 ---- */
  back: {
    get supported() {
      return supports('backKey');
    },
    register: backCap.registerBackHandler,
    installBrowser: backCap.installBrowserBack,
    hasHandler: backCap.hasBackHandler,
  },
} as const;

/* -------------------------------------------------------------------------- */
/* 类型导出（业务层写 props 时用）                                              */
/* -------------------------------------------------------------------------- */

export type { CapabilitySnapshot, Support, Supports, HostInfo, HostKind };
export type { SafeAreaInsets } from './caps/layout';
export type { DownloadOutcome, PickFileResult } from './caps/file';
export type { CameraDecision } from './caps/camera';
export type { GeoGuidance } from './caps/geo';
export type { NotifyState, CalendarState, UpdateCheck, DeviceInfo, AppInfo, SettingsTarget, OpenExternalResult, ShareOutcome } from './caps/misc';
export type { AdoptResult } from './caps/session';
export type { NativeQrEvent, NativeScanFeedbackKind } from './caps/qr';

/* -------------------------------------------------------------------------- */
/* 启动时的初始化（main.tsx 调一次）                                           */
/* -------------------------------------------------------------------------- */

/**
 * 初始化能力层。**必须在渲染之前调**，否则壳在首帧前发来的事件会丢。
 *
 * 做三件事：
 *  1. 接管 `window.__cpNative`（把壳的单一对象换成多监听器分发器）
 *  2. 装 `__cpBack` 协议（壳按返回键先关弹窗）
 *  3. 把安全区写进 CSS 变量（壳内 `env()` 恒为 0，必须由桥给）
 *
 * 刻意**不做**的：
 *  · 不在这里注册 Service Worker —— 那是 `lib/pwa/register.ts`，且要按宿主决定
 *  · 不在这里请求任何权限 —— 权限必须由用户手势触发
 */
export function initCapabilityLayer(): void {
  installNativeEventBus();
  installBackProtocol();
  /**
   * 浏览器侧的后退（iPad 侧滑、桌面 Alt+←）要与壳的返回键共用同一个栈。
   *
   * 漏了这一步的后果：壳里能关弹窗，浏览器里侧滑却**直接退页面**
   * —— iPad 上尤其明显（它没有返回键，只有手势）。
   */
  backCap.installBrowserBack();

  /**
   * 桥返回的 JSON 解析失败时上报一条（`W-A-53`）。
   *
   * 挂在这里而不是 `bridge.ts` 内部，是为了避免 `bridge → diag → capability`
   * 的循环依赖：能力层不直接依赖诊断模块，只留一个可注入的钩子。
   */
  setBridgeBadJsonHook((info) => {
    miscCap.report('bridge_bad_json', info);
  });

  try {
    layoutCap.applySafeAreaVars();
    // 键盘高度变化写进 CSS 变量，供 sticky 底栏使用
    layoutCap.onKeyboardChange((h) => layoutCap.applyKeyboardVar(h));

    /**
     * 安全区要跟着重算的三种时机：
     *
     *   · `cp:insets`  —— 壳自己派发的（旋转、系统切暗色、导航模式从三键切成手势）。
     *     壳在 `onConfigurationChanged` 里发这个事件，因为 manifest 声明了
     *     `configChanges="uiMode"`，Activity 不会重建，不主动通知就永远拿旧值。
     *   · `orientationchange` —— 浏览器/壳的横竖屏切换，安全区左右会变。
     *   · `resize` —— 分屏、折叠屏展开、软键盘收起（这时壳的 systemBars 不变，
     *     重算一次是幂等的，代价可以忽略）。
     *
     * 不监听 `resize` 的话，Android 分屏下底部 inset 会一直是错的。
     */
    const refreshInsets = () => {
      try {
        layoutCap.applySafeAreaVars();
      } catch {
        /* 取不到就保持旧值，不要清成 0 */
      }
    };
    window.addEventListener('cp:insets', refreshInsets);
    window.addEventListener('orientationchange', refreshInsets);
    window.addEventListener('resize', refreshInsets);
  } catch {
    /* 布局失败不影响功能 */
  }
}
