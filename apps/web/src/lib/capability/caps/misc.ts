/**
 * 其余系统能力：外链、保持常亮、设备信息、通知、日历、应用内更新、上报。
 *
 * 这一组共同点：**每一项都有"浏览器路径"和"壳路径"两条**，
 * 且其中几项在某个宿主上根本不存在。所以每个函数都先问 `capabilities()`，
 * 不支持就返回一个**明确的结果对象**（而不是 `void`），让调用方能给出降级文案。
 */

import { bridge, callBool, callJson, callSync, hasBridge } from '../bridge';
import { host, isNativeShell } from '../host';
import { capabilities } from '../probe';

/* -------------------------------------------------------------------------- */
/* A10 外部链接                                                                */
/* -------------------------------------------------------------------------- */

export interface OpenExternalResult {
  ok: boolean;
  /** 失败时给用户看的话（成功为 undefined） */
  message?: string;
}

/** 判断一个 URL 的 scheme 是否该交给系统（而不是网页内部导航） */
const SYSTEM_SCHEMES = ['tel:', 'mailto:', 'sms:', 'geo:', 'intent:', 'weixin://', 'alipays://'];

export function isSystemScheme(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return SYSTEM_SCHEMES.some((s) => lower.startsWith(s));
}

/**
 * 打开外部链接 / 系统 scheme。
 *
 * 壳内必须走桥：`tel:` / `mailto:` 在 WebView 里会被当成普通导航，
 * 结果是 `ERR_UNKNOWN_URL_SCHEME` 白屏（旧壳 `shouldOverrideUrlLoading`
 * 首行 `url.host ?: return false` 就是这个坑）。
 */
/**
 * 允许外跳的协议白名单。
 *
 * ## 为什么必须是白名单（2026-12-09 安全审查 H1）
 *
 * 原来是"系统 scheme 用 `location.href`，其余用 `window.open`，
 * 被拦了再退回 `location.href`"。`isSystemScheme()` 只是**分流判断**，
 * 不是白名单 —— 不在列表里的协议照样走 else 分支。
 *
 * 于是 `javascript:` 走这条路：
 *   1. `window.open('javascript:...')` 被弹窗拦截（返回 null，很常见）
 *   2. 兜底 `window.location.href = 'javascript:...'`
 *   3. **在本站 origin 执行** → `localStorage.getItem('cp_refresh_token')`
 *   4. refresh token 30 天有效 → 账号长期接管
 *
 * 只要任何一处把用户可控的字符串传进来（通知正文外链、活动描述里的链接、
 * 后端返回的 redirect 字段），这条链就成立。所以改成白名单，
 * 默认拒绝，并且**永不用 location.href 承接外部字符串**。
 */
const ALLOW_SCHEMES = new Set(['http:', 'https:', 'tel:', 'mailto:', 'sms:', 'geo:']);

/**
 * 校验并规范化外跳目标。
 *
 * @returns 规范化后的绝对 URL 字符串；不安全时返回 null
 */
export function safeExternalTarget(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  let parsed: URL;
  try {
    // 用当前页做 base，这样相对路径也能正确处理
    parsed = new URL(text, window.location.href);
  } catch {
    return null;
  }
  if (!ALLOW_SCHEMES.has(parsed.protocol)) return null;
  // http(s) 之外的系统 scheme 不带 host，其余一律要求有 host（挡掉畸形串）
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.host) return null;
  return parsed.toString();
}

export function openExternal(url: string): OpenExternalResult {
  const target = safeExternalTarget(url);
  if (!target) {
    // 不区分"空"与"不安全"的具体原因，避免给探测者提供信息
    return { ok: false, message: '这个链接不安全，已阻止打开' };
  }

  if (isNativeShell()) {
    if (!hasBridge()) {
      return { ok: false, message: '当前环境不能打开外部链接，请手动复制' };
    }
    const ok = callBool('openExternal', target);
    return ok ? { ok: true } : { ok: false, message: '打不开这个链接，请手动复制' };
  }

  /**
   * 浏览器：统一用 `<a target=_blank rel=noopener>` 触发。
   *
   * 不再用 `location.href` —— 那是 `javascript:` 能落地执行的唯一入口。
   * 用锚点点击的好处：系统 scheme 也能唤起（多数浏览器允许用户手势内的
   * `tel:` / `mailto:` 跳转），且不会被弹窗拦截。
   */
  try {
    const a = document.createElement('a');
    a.href = target;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return { ok: true };
  } catch {
    return { ok: false, message: '浏览器拦截了这个链接，请手动复制' };
  }
}

/* -------------------------------------------------------------------------- */
/* A9 保持屏幕常亮                                                             */
/* -------------------------------------------------------------------------- */

/** Wake Lock 句柄（浏览器路径；页面隐藏时必须释放，否则下次 request 会抛） */
let wakeSentinel: WakeLockSentinel | null = null;

interface WakeLockSentinel {
  release: () => Promise<void>;
  released: boolean;
  addEventListener: (type: string, fn: () => void) => void;
}

/**
 * 请求保持屏幕常亮。
 *
 * 不可用时**静默失败**（`W-A-18`：用户不关心这件事，弹提示反而是噪音）。
 * 典型场景：投屏大屏页、分片上传中。
 */
export async function keepAwake(on: boolean): Promise<boolean> {
  if (isNativeShell()) {
    if (!hasBridge()) return false;
    return callBool('setKeepAwake', on);
  }

  const nav = navigator as Navigator & { wakeLock?: { request: (t: string) => Promise<WakeLockSentinel> } };
  if (!nav.wakeLock) return false;

  if (!on) {
    try {
      await wakeSentinel?.release();
    } catch {
      /* ignore */
    }
    wakeSentinel = null;
    return true;
  }

  try {
    wakeSentinel = await nav.wakeLock.request('screen');
    // 页面被切到后台时系统会自动释放；这里同步状态，下次可见时由调用方重新请求
    wakeSentinel.addEventListener('release', () => {
      wakeSentinel = null;
    });
    return true;
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/* A14 设备信息                                                                */
/* -------------------------------------------------------------------------- */

export interface DeviceInfo {
  /** 壳给的 Android ID（浏览器为 null） */
  androidId: string | null;
  brand: string | null;
  model: string | null;
  /** 壳给的 SDK 版本（浏览器为 null） */
  sdk: number | null;
}

function isDeviceInfo(v: unknown): v is DeviceInfo {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.androidId === 'string' || typeof o.brand === 'string';
}

const EMPTY_DEVICE: DeviceInfo = { androidId: null, brand: null, model: null, sdk: null };

/**
 * 原生设备信息。
 *
 * 浏览器返回全 `null` —— 那种情况由现有 `lib/device.ts` 的
 * `deviceKey`/`deviceId`（canvas + 硬件特征）负责，**不要**在这里重复实现：
 * WebView 里 canvas 特征不稳定，而壳有真实 Android ID，两条路本来就该分开。
 */
export function deviceInfo(): DeviceInfo {
  if (!isNativeShell() || !hasBridge()) return { ...EMPTY_DEVICE };
  return callJson<DeviceInfo>('deviceInfo', EMPTY_DEVICE, { validate: isDeviceInfo });
}

/* -------------------------------------------------------------------------- */
/* A6 通知                                                                     */
/* -------------------------------------------------------------------------- */

export interface NotifyState {
  /** 这个宿主能不能收到通知 */
  supported: boolean;
  /** 用户是否已授权（综合结论：权限 + 系统开关都开了才算） */
  granted: boolean;
  /**
   * 运行时权限本身（Android 13+ 的 POST_NOTIFICATIONS）。
   * `false` 说明系统授权框还没同意过 —— 需要再请求一次权限。
   */
  permission?: boolean;
  /**
   * 权限有了，但用户在系统里关掉了本应用的通知。
   * 这种情况只能跳系统设置，应用内再怎么请求都没用。
   */
  channelEnabled?: boolean;
  /** 达不到支持条件时给用户看的一句说明 */
  reason?: string;
  /**
   * 系统版本够不够发 Live Updates（Android 16 / API 36+）。
   * `false` 时"签到窗口强通知"会退化成普通常驻通知。
   */
  liveSupported?: boolean;
  /** 系统是否允许本应用发 promoted 通知（用户可能关掉了） */
  promotedAllowed?: boolean;
  /** 排障用：系统 API 级别 */
  sdk?: number;
}

/** 一条 JobScheduler 任务的挂起原因 */
export interface BgDiagJob {
  jobId: number;
  isWorkManager: boolean;
  intervalMin: number;
  reasons: string[];
  /**
   * 这些原因里有没有**真的被系统限制**的。
   *
   * 由原生侧判定：分组降级 / 后台受限 / 配额 / 用户挂起 → true；
   * 「等最小延迟到期」「等网络」「正在执行」这类任务自己的排期状态 → false。
   * 网页不能只凭 `reasons.length > 0` 判断 —— 一个完全正常的 15 分钟
   * 周期任务任何时刻都至少有一条「等最小延迟到期」，那会把健康状态报成警告。
   */
  blocking?: boolean;
  durations?: Record<string, string>;
  error?: string;
}

/** 后台可靠性诊断快照 */
export interface BgDiag {
  sdk?: number;
  powerSaveMode?: boolean;
  deviceIdle?: boolean;
  standbyBucket?: string;
  backgroundRestricted?: boolean;
  notificationsEnabled?: boolean;
  jobs?: BgDiagJob[];
  error?: string;
}

/**
 * 读后台诊断（仅 Android 壳）。
 *
 * 这些信号合起来回答一个问题：**系统有没有在压我的后台任务，为什么。**
 * 排查"没收到通知"时先看这个，比翻服务器日志快得多。
 */
export function backgroundDiag(): BgDiag | null {
  if (!isNativeShell() || !hasBridge()) return null;
  return callJson<BgDiag>('bgDiag', {}, { validate: (v) => typeof v === 'object' && v !== null });
}

/**
 * 触觉反馈（仅 Android 壳）。
 *
 * 班委扫码代签时是连续操作，靠触觉确认成功比抬头看屏幕快得多。
 * 没有马达、被系统禁用、或在浏览器里打开时，静默什么都不做。
 */
export function haptic(kind: 'success' | 'failure' = 'success'): void {
  if (!isNativeShell() || !hasBridge()) return;
  const raw = bridge();
  const fn = raw?.haptic;
  if (typeof fn !== 'function') return;
  try {
    (fn as (k: string) => void).call(raw, kind);
  } catch {
    // 触觉是锦上添花，失败不影响任何流程
  }
}

/**
 * 打卡后静默采集环境指纹（仅 Android 壳）。
 *
 * ## 为什么放在"打卡成功后"
 *
 * 判定靠的是"同场共识" —— 同一场活动里所有人都在同一个房间，
 * WiFi / BLE 环境高度重合。所以在人真的到场并打卡的那一刻采一次，
 * 数据质量最高，也不构成轨迹。
 *
 * ## 为什么不等结果
 *
 * 原生侧要做约 2.5 秒的 BLE 扫描。同步等待会把签到成功的交互拖慢，
 * 而这份数据本来就是辅助性质 —— 发出去就不管了。
 */
export function sampleEnv(activityId: string, windowKind: 'in' | 'out'): void {
  if (!isNativeShell() || !hasBridge()) return;
  const raw = bridge();
  const fn = raw?.sampleEnv;
  if (typeof fn !== 'function') return;
  try {
    // 桥方法是"即发即忘"：原生侧派发到后台线程，约 2.5 秒的 BLE 扫描不阻塞网页
    (fn as (a: string, b: string) => void).call(raw, activityId, windowKind);
  } catch {
    // 采集失败绝不能影响签到结果
  }
}

/**
 * 请求通知权限（Android 13+ 的 POST_NOTIFICATIONS）。
 *
 * 原生侧会弹系统授权框。**只应该由用户显式点击触发** ——
 * 启动时那次请求由壳自己发起（`NotifyHelper.ensurePermission`），
 * 网页不要自动调，否则会变成"一进页面就弹窗"。
 */
export function requestNotification(): boolean {
  if (!isNativeShell() || !hasBridge()) return false;
  return callBool('requestNotificationPermission');
}

/**
 * 通知能力状态。
 *
 * 四种情况要分别说清楚，不能笼统地"不支持"：
 *  · 壳 → 支持（前台服务/轮询），但用户可能关掉了系统通知
 *  · iOS 裸开 Safari → 必须先去主屏，这是最常见的困惑点（`W-W-13`）
 *  · iOS < 16.4 → 系统就不支持
 *  · 桌面/Android Chrome → Notification API
 */
export function notifyState(): NotifyState {
  const caps = capabilities();
  const h = host();

  if (caps.hostKind === 'android_shell') {
    if (!hasBridge()) return { supported: false, granted: false, reason: '当前环境收不到推送' };

    /**
     * 读原生的真实状态，**不要**拿 `isRealtimeEnabled` 冒充"已授权"。
     *
     * 那两个是不同的事：
     *   · `isRealtimeEnabled` = 用户是否开启了实时通道（前台服务）
     *   · 通知能不能发 = POST_NOTIFICATIONS 权限 + 系统里没关掉本应用通知
     *
     * 之前混用，导致「实时通道开着但通知权限没授予」时界面显示"已授权"，
     * 而实际上一条通知都发不出来 —— 2026-12-09 排查"没有通知"时
     * 就是被这个假状态误导了一轮。
     */
    const raw = callJson<{
      permission?: boolean;
      channelEnabled?: boolean;
      granted?: boolean;
      liveSupported?: boolean;
      promotedAllowed?: boolean;
      sdk?: number;
    }>('notifyState', {}, { validate: (v) => typeof v === 'object' && v !== null });

    const permission = raw.permission === true;
    const channelEnabled = raw.channelEnabled === true;
    const granted = raw.granted === true;

    let reason: string | undefined;
    if (!permission) reason = '还没授予通知权限，请在弹窗中点「允许」';
    else if (!channelEnabled) reason = '通知权限有了，但系统里关掉了本应用通知';

    return {
      supported: true,
      granted,
      permission,
      channelEnabled,
      reason,
      liveSupported: raw.liveSupported === true,
      promotedAllowed: raw.promotedAllowed === true,
      sdk: typeof raw.sdk === 'number' ? raw.sdk : undefined,
    };
  }

  if (caps.notify === 'no') {
    if (h.kind === 'ios_safari' || h.kind === 'ipad') {
      return {
        supported: false,
        granted: false,
        reason: 'iPhone / iPad 需要先「添加到主屏幕」，再从主屏打开才能收通知',
      };
    }
    if (h.kind === 'wechat') {
      return { supported: false, granted: false, reason: '微信内收不到通知，请用浏览器打开' };
    }
    return { supported: false, granted: false, reason: '本机收不到推送，打开页面时会显示未读数' };
  }

  let granted = false;
  try {
    granted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
  } catch {
    granted = false;
  }
  return { supported: true, granted };
}

/* -------------------------------------------------------------------------- */
/* A7 系统日历                                                                 */
/* -------------------------------------------------------------------------- */

export interface CalendarState {
  supported: boolean;
  enabled: boolean;
  /** 不支持的宿主给一句说明（iOS 要说清"可以下载 .ics"） */
  reason?: string;
}

function isCalendarStatus(v: unknown): v is { enabled: boolean } {
  return Boolean(v && typeof v === 'object' && typeof (v as { enabled?: unknown }).enabled === 'boolean');
}

/**
 * 日历能力状态。
 *
 * **只有 Android 壳能写系统日历** —— Safari/WKWebView/Chrome 都没有
 * `CalendarContract` 的等价 API。这是平台硬约束，不是没做。
 *
 * 所以在 iOS / 桌面 / 微信上：`supported: false`，UI 必须**隐藏整块**
 * （不是灰按钮），改给 `.ics` 下载。
 */
export function calendarState(): CalendarState {
  // 只有 Android 壳有 CalendarContract；harmony_shell 即使注入了桥也没有日历实现
  if (host().kind !== 'android_shell' || !hasBridge()) {
    return {
      supported: false,
      enabled: false,
      reason: '当前环境不能写入系统日历，可以下载日历文件后手动导入',
    };
  }
  const status = callJson<{ enabled: boolean }>('calendarStatus', { enabled: false }, {
    validate: isCalendarStatus,
  });
  return { supported: true, enabled: status.enabled };
}

export function setCalendarEnabled(on: boolean): boolean {
  if (host().kind !== 'android_shell' || !hasBridge()) return false;
  return callBool('setCalendarEnabled', on);
}

export function syncCalendar(silent = false): boolean {
  if (host().kind !== 'android_shell' || !hasBridge()) return false;
  return silent ? callBool('syncCalendarSilently') : callBool('syncCalendarNow');
}

/* -------------------------------------------------------------------------- */
/* A8 应用内更新                                                               */
/* -------------------------------------------------------------------------- */

export interface UpdateCheck {
  supported: boolean;
  /** 有可用更新时壳会给 versionName */
  versionName?: string;
  /** 不支持的说明（iOS 上要说"刷新即可"） */
  reason?: string;
}

/**
 * 检查更新。
 *
 * 壳侧由 `checkUpdate` 自己负责「拉版本 → 下载 → 校验 → 拉起安装器」全流程，
 * 网页只发起与展示结果。
 *
 * iOS PWA 的"更新"不是这个 —— 那是 `pwa/register.ts` 的 SW 版本嗅探，
 * 文案必须是「有新版本，刷新即可」，不能说「更新应用」（`W-W-11`）。
 */
export function checkUpdate(manual = false): UpdateCheck {
  const caps = capabilities();
  if (caps.update === 'no') {
    const h = host();
    if (h.kind === 'ios_pwa' || h.kind === 'ios_safari' || h.kind === 'ipad') {
      return { supported: false, reason: '有新版本时刷新页面即可，无需安装' };
    }
    return { supported: false, reason: '当前环境不支持应用内更新' };
  }
  if (!hasBridge()) return { supported: false, reason: '当前环境不支持应用内更新' };
  const ok = callBool('checkUpdate', manual);
  return ok ? { supported: true } : { supported: false, reason: '检查更新失败，请稍后重试' };
}

/* -------------------------------------------------------------------------- */
/* A15 上报                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 上报一条诊断事件。
 *
 * 优先 `sendBeacon`（页面关闭时也能发出），否则 `fetch(keepalive:true)`。
 * **永不抛** —— 上报失败不许影响业务。
 */
export function report(type: string, detail: Record<string, unknown> = {}): void {
  if (capabilities().report === 'no') return;
  const payload = JSON.stringify({
    type,
    at: new Date().toISOString(),
    host: host().kind,
    url: typeof location !== 'undefined' ? location.pathname : '',
    ...detail,
  });

  try {
    const nav = navigator as Navigator & { sendBeacon?: (url: string, data: Blob) => boolean };
    if (typeof nav.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      if (nav.sendBeacon('/api/app/log', blob)) return;
    }
  } catch {
    /* 落到 fetch */
  }

  try {
    void fetch('/api/app/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* ignore */
  }
}

/* -------------------------------------------------------------------------- */
/* 设置页跳转（各宿主差异最大的一处）                                           */
/* -------------------------------------------------------------------------- */

export type SettingsTarget =
  | 'notify'
  | 'autostart'
  | 'accessibility'
  | 'install'
  | 'calendar'
  | 'app';

/**
 * 打开系统设置页。
 *
 * 壳内走桥的 `openSettings(kind)`；浏览器里**什么都做不了** ——
 * 网页无法打开系统设置，所以返回 `false` 让调用方改文案
 * （比如 `W-A-34`：壳内说"去系统设置 → 应用 → 权限"，
 *  浏览器里说"点地址栏左侧的锁形图标"）。
 */
export function openSettings(kind: SettingsTarget): boolean {
  if (isNativeShell() && hasBridge()) {
    return callBool('openSettings', kind);
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* 同步读版本信息                                                              */
/* -------------------------------------------------------------------------- */

export interface AppInfo {
  versionCode: number;
  versionName: string;
  baseUrl: string;
  packageName: string;
}

function isAppInfo(v: unknown): v is AppInfo {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.versionCode === 'number' && typeof o.versionName === 'string';
}

export function appInfo(): AppInfo | null {
  if (!isNativeShell() || !hasBridge()) return null;
  const info = callJson<AppInfo>('appInfo', null as unknown as AppInfo, { validate: isAppInfo });
  return info ?? null;
}

/** 壳的桥版本号（无桥返回 0） */
export function bridgeVersion(): number {
  const v = callSync<number>('bridgeVersion', 0);
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/* -------------------------------------------------------------------------- */
/* v1.4 原生桥接扩展：系统分享、屏幕高亮、桌面小组件即时刷新                       */
/* -------------------------------------------------------------------------- */

export interface ShareOutcome {
  ok: boolean;
  channel: 'native' | 'web-share' | 'clipboard' | 'unsupported';
  message?: string;
}

/**
 * 分享一段文本（可选附带 URL）：
 * 1. Android / HarmonyOS 原生壳 → 调 `ClassPlusNative.shareText(title, body)`
 * 2. 支持 Web Share API 的移动端浏览器 → `navigator.share`
 * 3. 其他浏览器 → 复制到剪贴板并提示已复制
 */
export async function shareText(title: string, text: string, url?: string): Promise<ShareOutcome> {
  const fullText = url ? `${text}\n${url}` : text;

  if (isNativeShell() && hasBridge()) {
    const ok = callBool('shareText', title, fullText);
    if (ok) return { ok: true, channel: 'native' };
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text, ...(url ? { url } : {}) });
      return { ok: true, channel: 'web-share' };
    } catch (err) {
      // 用户主动取消分享不报错也不降级覆盖剪贴板
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { ok: false, channel: 'web-share', message: '已取消分享' };
      }
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(fullText);
      return { ok: true, channel: 'clipboard', message: '内容已复制到剪贴板，可直接粘贴到班级群' };
    } catch {
      /* 继续降级 */
    }
  }

  return { ok: false, channel: 'unsupported', message: '当前环境不支持分享，请手动复制' };
}

/**
 * 临时调节原生壳屏幕亮度（用于出示签到二维码 / 大屏投屏）。
 * @param level `0.0 ~ 1.0` 指定亮度，`-1` 恢复系统自动亮度。非原生壳环境静默返回 false。
 */
export function setScreenBrightness(level: number): boolean {
  if (!isNativeShell() || !hasBridge()) return false;
  const clamped = level < 0 ? -1 : Math.max(0.05, Math.min(1, level));
  return callBool('setScreenBrightness', clamped);
}

/**
 * 通知原生壳立即刷新桌面小组件（Glance Widgets）。
 * 签到完成或调课保存后调用，消除桌面小组件最多 15~30 分钟的同步延迟。
 */
export function refreshWidgetsNow(): boolean {
  if (!isNativeShell() || !hasBridge()) return false;
  return callBool('refreshWidgetsNow');
}
