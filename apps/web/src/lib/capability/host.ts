/**
 * 宿主判定 —— 唯一允许读 UA / display-mode / 原生桥的地方。
 *
 * ## 铁律
 *
 * `grep -rn "isIOS\|isAndroid\|MicroMessenger\|display-mode\|ClassPlusNative" src --include=*.tsx`
 * 在 `src/lib/capability/` **之外必须 0 命中**。业务组件只许问「能力」（`caps.*`），
 * 不许问「我跑在哪儿」—— 一旦允许，整个代码库会长满 `if (isIOS()) ... else if (isWeChat()) ...`，
 * 而每加一个宿主就要改 20 个文件。
 *
 * ## 为什么不是 `isNativeApp()` 二分
 *
 * 因为要服务的宿主是 **7 种**，不是 2 种：
 *
 * | 宿主 | 扫码 | 下载 | 写日历 | 后台通知 | 装到桌面 |
 * |---|---|---|---|---|---|
 * | `android_shell` | ✅ WebView | ✅ 原生桥 | ✅ 桥 | ✅ 前台服务/轮询 | ✅ 真 APK |
 * | `android_browser` | ✅ | ✅ `<a download>` | ❌ | ❌ | ✅ PWA |
 * | `ios_pwa`（主屏） | ✅ 14.3+ | ⚠️ 有缺陷 | ❌ | ✅ 16.4+ Web Push | 已装 |
 * | `ios_safari`（裸开） | ✅ 14.3+ | ⚠️ 有缺陷 | ❌ | ❌ | 只能加主屏 |
 * | `ipad` | ✅ | ⚠️ | ❌ | ⚠️ 16.4+ | 只能加主屏 |
 * | `wechat` | ❌ 基本不可用 | ❌ 被拦 | ❌ | ❌ | ❌ |
 * | `desktop` | ✅ | ✅ | ❌ | ✅ Web Push | ✅ PWA |
 *
 * 把 `wechat` 和 `android_browser` 混为一谈，直接后果是微信里点扫码转圈到超时
 * —— 而学生**主要入口就是微信**（班群发的链接）。这条单独列进 `W-A-05`。
 */

/** 七种宿主。**顺序有意义**：判定时按这个优先级逐条匹配，先命中先返回。 */
export type HostKind =
  | 'android_shell'
  /**
   * HarmonyOS NEXT 原生壳（ArkWeb）。
   *
   * 与 `android_shell` 分开而不是复用，原因有三：
   *   · **深链**：走 `want` 的 `uri`，不是 `open_path` extra
   *   · **推送**：走 Push Kit，不是前台服务轮询；Web Push 在 ArkWeb 不可用
   *   · **日历**：鸿蒙没有 `CalendarContract`，壳也写不了系统日历
   * 混成一个 kind 会让上面三件事只能靠"再判一次 UA"补丁。
   */
  | 'harmony_shell'
  | 'wechat'
  | 'ios_pwa'
  | 'ios_safari'
  | 'ipad'
  | 'android_browser'
  | 'desktop';

export interface HostInfo {
  /** 宿主种类 */
  kind: HostKind;
  /** 是否 iOS 系（含 iPadOS） */
  ios: boolean;
  /** 是否 Android 系（含壳） */
  android: boolean;
  /** iOS 主版本号；解析不到给 0（按最低版本保守处理，见 `W-A-06`） */
  iosVersion: number;
  /** 是否已「添加到主屏」运行（iOS 与 Android 判定方式不同） */
  standalone: boolean;
  /** 是否在 ClassPlus 原生壳里（且桥**可信**） */
  native: boolean;
}

/* -------------------------------------------------------------------------- */
/* 桥可信判定                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 原生桥的最小形状。字段全部可选 —— 旧壳可能没有新方法。
 * 真正的调用封装在 `bridge.ts`，这里只做**可信性判定**。
 */
export interface RawNativeBridge {
  bridgeVersion?: () => unknown;
  isTrusted?: () => unknown;
  /**
   * 壳自报宿主种类（`'android_shell'` / `'harmony_shell'`）。
   * 缺省按 `android_shell` 处理 —— 只有 Android 壳认识这个契约。
   */
  hostKind?: () => unknown;
  [key: string]: unknown;
}

function rawBridge(): RawNativeBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { ClassPlusNative?: RawNativeBridge; Android?: RawNativeBridge };
  // `ClassPlusNative` 是新契约；`Android` 是旧壳的对象名，兼容一个版本
  return w.ClassPlusNative ?? w.Android ?? null;
}

/**
 * 桥可信 = 对象存在 **且** `bridgeVersion()` 是函数且 ≥ 1 **且** `isTrusted()` 为 true。
 *
 * 为什么只看对象存在不算数（`W-A-02`）：
 *   `addJavascriptInterface` 注入的桥对**所有**页面可见，包括别人塞进 WebView 的第三方页。
 *   壳用 `isTrusted()` 自报"当前页在站内白名单里"，网页侧必须据此二次确认 ——
 *   否则一个被劫持的导航就能调用 `downloadFile` / `openExternal` 做坏事。
 *
 * 为什么要求 `bridgeVersion >= 1`：
 *   旧壳（`com.example.classplus.legacy`）只有 `window.Android`，没有 `bridgeVersion`。
 *   它的方法语义（`startUpdate` 而不是 `checkUpdate`）与新契约不同，混用会静默出错。
 *   宁可当成"没有桥"，全部走网页降级路径 —— 那个壳本来也不再支持。
 */
export /**
 * 桥可信判定 —— **fail-closed**（2026-12-09 安全审查 H3）。
 *
 * ## 原来的写法是 fail-open
 *
 * ```
 * if (typeof b.isTrusted === 'function' && b.isTrusted() !== true) return null;
 * ```
 *
 * `isTrusted` 方法**缺失即视为可信**。虽然当前壳里它存在，但这是
 * "契约靠自觉"的写法：任何一次壳侧重构（换类名、改签名、proguard
 * 改方法名）都会静默退化成"对象存在就信"，而网页侧没有任何第二道防线。
 *
 * `addJavascriptInterface` 注入的桥对 WebView 里**每个 frame** 都可见，
 * 包括跨域 iframe。一旦退化成 fail-open，第三方 iframe 立刻拿到
 * `downloadFile` / `openExternal` / `adoptSession`。
 *
 * ## 现在两道都必须过
 *
 * 1. `isTrusted()` 必须**显式返回 true**（方法不存在也拒绝）
 * 2. 网页自己再校验一次 origin —— 不把信任完全交给原生自报
 */
function trustedBridge(): RawNativeBridge | null {
  const b = rawBridge();
  if (!b) return null;
  try {
    if (typeof b.bridgeVersion !== 'function') return null;
    const v = Number(b.bridgeVersion());
    if (!Number.isFinite(v) || v < 1) return null;

    // ① 壳必须明确说"当前页在站内白名单里"
    if (typeof b.isTrusted !== 'function') return null;
    if (b.isTrusted() !== true) return null;

    // ② 网页侧的独立校验：不依赖原生自报
    if (typeof window !== 'undefined' && !isSiteOrigin(window.location.hostname)) return null;
  } catch {
    return null;
  }
  return b;
}

/**
 * 当前 hostname 是否属于本站。
 *
 * ## 为什么不用硬编码
 *
 * 站点的域名随部署环境变（不能硬编码某个域）。所以从**当前页自身**推导"本站"：
 * 宿主必须与当前文档 hostname 相同、且处于 HTTPS 安全上下文，才算本站。
 *
 * 这看起来是循环论证（"自己当然等于自己"），但它的真正用途是：
 * **当页面被导航到第三方域时，`location.hostname` 会变**，
 * 而桥对象仍然存在。此时 host 校验就起作用了 —— 它挡的是
 * "页面已经不是我们的站了，但桥还挂在那儿"这种情况。
 *
 * 额外挡住的一类：`file://`、`data:`、`about:blank` 这些没有 hostname
 * 的上下文（`hostname` 为空串），它们本来就不该有桥权限。
 */
function isSiteOrigin(hostname: string): boolean {
  if (!hostname) return false;
  // IP 直连（开发/内网）也允许，但要求是回环地址
  if (/^(127\.0\.0\.1|localhost|\[::1\])$/i.test(hostname)) return true;
  if (typeof window === 'undefined') return false;
  const loc = window.location;
  if (!loc || loc.hostname !== hostname) return false;
  // 必须 HTTPS（或浏览器判定的安全上下文），拒绝 file://、data:、明文外域等
  return loc.protocol === 'https:' || window.isSecureContext === true;
}

/* -------------------------------------------------------------------------- */
/* 判定                                                                        */
/* -------------------------------------------------------------------------- */

function ua(): string {
  return typeof navigator !== 'undefined' ? (navigator.userAgent || '') : '';
}

/** 解析 iOS 主版本号。解析不到返回 0（按最低版本保守处理）。 */
function parseIosVersion(agent: string): number {
  const m = /OS (\d+)[._](\d+)/.exec(agent);
  if (!m) return 0;
  const major = Number(m[1]);
  return Number.isFinite(major) ? major : 0;
}

/**
 * 是否「已安装并独立运行」。
 *
 * iOS 用 `navigator.standalone`（非标准但 Safari 一直有）；
 * Android/桌面用 `display-mode: standalone`（或 `fullscreen` / `minimal-ui`）。
 * 两者都要查 —— 同一个 PWA 在不同平台上报的渠道不同。
 */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  try {
    if (typeof window.matchMedia !== 'function') return false;
    const mq = (q: string) => window.matchMedia(q).matches;
    return mq('(display-mode: standalone)') || mq('(display-mode: fullscreen)');
  } catch {
    return false;
  }
}

/**
 * 判定宿主。**顺序固定**，先命中先返回。
 *
 * 顺序的理由：
 *   1. 桥可信 → 一定在壳里，别的特征都不重要（壳的 UA 里也会带 Android/Chrome）
 *   2. 微信 → 它的 UA 同时含 `Android` 或 `iPhone`，必须**先于**平台判定拦下来
 *   3. iOS PWA → 主屏运行，通知能力与 Safari 裸开**完全不同**
 *   4. iOS Safari → 裸开
 *   5. iPad → iPadOS 13+ 默认发桌面 UA（`Macintosh`），只能靠触摸点数识别；
 *      不判这一条，iPad 会被当成 `desktop`，然后 `env(safe-area-inset-*)` 和
 *      Web Push 门禁全部判错
 *   6. Android 浏览器
 *   7. 其余 → 桌面
 */
/**
 * 是否在**任意原生壳**里（Android 或 HarmonyOS）。
 *
 * 大量逻辑只关心"有没有原生桥"（返回键、下载、定位、SW 注册、深链唤起），
 * 与"壳是哪个系统"无关。把这些判断写成 `kind === 'android_shell'`
 * 会让新增的鸿蒙壳在每一处都退化成浏览器行为 —— 所以统一走这个函数，
 * **只有真正平台相关的分支**（推送通道、日历、深链 extra 格式）才判具体 kind。
 */
export function isNativeShell(kind: HostKind = host().kind): boolean {
  return kind === 'android_shell' || kind === 'harmony_shell';
}

export function detectHost(): HostInfo {
  const agent = ua();
  const native = trustedBridge() !== null;
  const standalone = isStandalone();
  const ios = /iPad|iPhone|iPod/.test(agent) || (/Macintosh/.test(agent) && isIpadTouch());
  const android = /Android/i.test(agent);
  const iosVersion = ios ? parseIosVersion(agent) : 0;

  const base = { ios, android, iosVersion, standalone, native };

  // ① 壳优先：桥可信就一定是壳，UA 特征一概不看
  if (native) {
    /*
      是哪一种壳，由**桥自己说**（`hostKind()`），不靠 UA 猜。
      ArkWeb 的 UA 里带 `OpenHarmony`/`ArkWeb`，但那是浏览器标识，
      换一个 WebView 内核就变；桥上报的是壳的实现，稳定得多。
    */
    const declared = trustedBridge()?.hostKind?.();
    const kind: HostKind = declared === 'harmony_shell' ? 'harmony_shell' : 'android_shell';
    return { ...base, kind };
  }

  // ② 微信（Android / iOS 两种 UA 都要拦）
  if (/MicroMessenger/i.test(agent)) return { ...base, kind: 'wechat' };

  // ③ iOS 主屏 PWA
  if (ios && !isIpadTouch() && standalone) return { ...base, kind: 'ios_pwa' };

  // ④ iPad（含 iPadOS 桌面 UA）—— 必须早于 desktop
  if (isIpadTouch()) return { ...base, kind: 'ipad' };

  // ⑤ iOS Safari 裸开
  if (ios) return { ...base, kind: 'ios_safari' };

  // ⑥ Android 浏览器
  if (android) return { ...base, kind: 'android_browser' };

  // ⑦ 桌面
  return { ...base, kind: 'desktop' };
}

/**
 * 是否 iPad（含 iPadOS 13+ 的桌面 UA）。
 *
 * iPadOS 13 起 Safari 默认发 `Macintosh` UA，只能靠 `maxTouchPoints` 区分
 * —— Mac 的触摸板不算 `maxTouchPoints`，真 Mac 上该值是 0。
 */
function isIpadTouch(): boolean {
  const agent = ua();
  if (/iPad/.test(agent)) return true;
  if (!/Macintosh/.test(agent)) return false;
  const points = typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0;
  return (points ?? 0) > 1;
}

/* -------------------------------------------------------------------------- */
/* 冻结与刷新                                                                  */
/* -------------------------------------------------------------------------- */

let cached: HostInfo | null = null;

/**
 * 取宿主信息。首次调用时计算并**冻结**，之后直接返回同一份。
 *
 * 为什么冻结（`W-A-03`）：宿主在页面生命周期内不会变。允许重算只会让
 * 不同组件在同一帧里拿到不同答案（比如桥异步注入的中间态），
 * 那是最难查的一类 bug。
 *
 * 唯一例外：壳可能比页面晚注入桥（`onPageStarted` 之后才 `addJavascriptInterface`）。
 * 那种情况由 `refreshHost()` 显式刷新**一次**。
 */
export function host(): HostInfo {
  if (cached) return cached;
  let result: HostInfo;
  try {
    result = Object.freeze(detectHost());
  } catch {
    // 判定本身出错 → 按桌面处理（最保守：不进任何原生分支）
    result = Object.freeze<HostInfo>({
      kind: 'desktop',
      ios: false,
      android: false,
      iosVersion: 0,
      standalone: false,
      native: false,
    });
  }
  cached = result;
  // 排障用：壳侧可在 onPageFinished 后读到（`W-A-07`）
  try {
    (window as unknown as { __CP_HOST__?: HostKind }).__CP_HOST__ = result.kind;
  } catch {
    /* ignore */
  }
  return result;
}

/**
 * 强制重算一次（桥晚注入时用）。
 * 只在 `bridgeReady` 事件里调用，业务代码不许调。
 */
export function refreshHost(): HostInfo {
  cached = null;
  return host();
}

/** 便捷判定：是否在可信壳内 */
export function isNativeApp(): boolean {
  return host().native;
}