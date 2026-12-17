/**
 * 设备识别：拆成两层。
 *
 *   deviceKey  跨浏览器稳定 —— 同一台手机换 Chrome / Safari / 微信内置浏览器，
 *              算出来的值不变。只用「硬件与系统」维度，不含任何浏览器特征。
 *
 *   deviceId   浏览器级精确 —— 在 deviceKey 基础上叠加 localStorage salt、
 *              UA 和 canvas 渲染特征，同一个浏览器同一个身份。
 *
 * 为什么必须分开：
 *   设备切换拦截要防的是「一台手机轮流登好几个账号」，而它换浏览器就能绕过
 *   只看 deviceId 的判定。但反过来只看 deviceKey 会把「同型号的另一台手机」
 *   认成同一台 —— 一个班十几台 iPhone 13，全被算成一台，误伤到没法用。
 *
 * 所以拦截逻辑用两者配合（见 auth.service.guardDeviceSwitching）：
 *   deviceId 命中 → 确定是同一浏览器，直接拦
 *   deviceKey 命中但 deviceId 不同 → 只有当这个 key 历史上只出现过 1 个
 *   deviceId 时才认定是「换浏览器」，否则视为同型号碰撞，放行。
 */

const SALT_KEY = 'cp.device.salt';

/** 本页兜底盐：所有持久化手段都不可用时用它（进程内唯一） */
let memorySalt: string | null = null;

function newSalt(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '')
    : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

function readCookie(name: string): string {
  try {
    const hit = document.cookie.split('; ').find((row) => row.startsWith(`${name}=`));
    return hit ? decodeURIComponent(hit.slice(name.length + 1)) : '';
  } catch {
    return '';
  }
}

function writeCookie(name: string, value: string): void {
  try {
    // SameSite=Lax + 一年：定位打卡永远是同源顶层页面，够用且不会被第三方场景清掉
    document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    /* 写不了就算了，继续降级 */
  }
}

/**
 * 设备盐：**必须永远拿到一个值**。
 *
 * ## 为什么这行代码很关键
 *
 * `deviceId()` = fnv(salt + UA + language + canvas)。盐是随机的，
 * 所以不同手机必然算出不同哈希。
 *
 * 但原来 `readSalt()` 在 localStorage 抛异常时直接 `return ''` ——
 * 盐变空串之后，哈希就只剩 UA + 语言 + canvas。
 * **同一个型号的两台 iPhone（同 iOS 版本）这三项完全一致**，于是被算成同一个设备，
 * 风控里报出「手机共用」的误报。
 *
 * 实测证据（2026-12-09）：2026000102 与 2026000108 两台不同的 iPhone 13 系
 * 在 iOS 26.6 下算出同一个哈希 b13d23dd…；而 2026000108 那台在 iOS 26.4.1 时
 * 是另一个哈希（UA 变了）—— 说明两台机器都拿到了空盐。
 * iOS Safari 在「阻止所有 Cookie」或某些 PWA 容器里 localStorage 会抛异常。
 *
 * 现在按 localStorage → sessionStorage → cookie → 进程内随机 依次降级，
 * 任何一级拿到的都是**每台设备各自独立**的随机值。
 * 最差情况（全不可用）退化成"每次打开页面换一个哈希"：
 * 代价是这类用户的「共用设备」检测失效，但**宁可漏报也不能误告**。
 */
function readSalt(): string {
  for (const store of ['localStorage', 'sessionStorage'] as const) {
    try {
      const s = window[store];
      const hit = s.getItem(SALT_KEY);
      if (hit && hit.length >= 16) return hit;
      const fresh = newSalt();
      s.setItem(SALT_KEY, fresh);
      return fresh;
    } catch {
      /* 该级不可用，继续降级 */
    }
  }

  const fromCookie = readCookie(SALT_KEY);
  if (fromCookie && fromCookie.length >= 16) return fromCookie;
  const fresh = newSalt();
  writeCookie(SALT_KEY, fresh);
  if (readCookie(SALT_KEY).length >= 16) return fresh;

  if (!memorySalt) memorySalt = newSalt();
  return memorySalt;
}

function fnv(raw: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 32);
}

function canvasTag(): string {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 40;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.textBaseline = 'top';
    ctx.font = '14px Arial';
    ctx.fillStyle = '#f60';
    ctx.fillRect(100, 1, 62, 20);
    ctx.fillStyle = '#069';
    ctx.fillText('ClassPlus 班级站群', 2, 15);
    return canvas.toDataURL().slice(-64);
  } catch {
    return '';
  }
}

/** 只看硬件与系统：同一台设备换浏览器不变 */
export function deviceKey(): string {
  const nav = typeof navigator !== 'undefined' ? navigator : ({} as Navigator);
  const scr = typeof screen !== 'undefined' ? screen : ({} as Screen);
  const navx = nav as unknown as { deviceMemory?: number; maxTouchPoints?: number; platform?: string };
  const parts = [
    navx.platform ?? '',
    String(navx.deviceMemory ?? ''),
    String(nav.hardwareConcurrency ?? ''),
    String(navx.maxTouchPoints ?? ''),
    Intl.DateTimeFormat().resolvedOptions().timeZone ?? '',
    `${scr.width ?? 0}x${scr.height ?? 0}x${scr.colorDepth ?? 0}x${(typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 0)}`,
  ];
  return fnv('key|' + parts.join('|'));
}

/** 浏览器级：salt + UA + canvas，同浏览器稳定，换浏览器就变 */
export function deviceId(): string {
  const nav = typeof navigator !== 'undefined' ? navigator : ({} as Navigator);
  const parts = [readSalt(), nav.userAgent ?? '', nav.language ?? '', canvasTag()];
  return fnv('id|' + parts.join('|'));
}

/** 兼容旧调用点（签到只需要一个值，给精确的那个） */
export function deviceHash(): string {
  return deviceId();
}

/* ========================================================================== */
/* 全量设备信号采集                                                            */
/* ========================================================================== */

/**
 * 把浏览器能说的一切都采下来，交给服务端存档。
 *
 * 采集原则：
 *   1. **能采就采，现在没用也采** —— 指纹算法以后要加维度、误判要复盘、
 *      「某个 deviceKey 到底是不是同一台手机」要能回答，只有原始数据能回答。
 *   2. **绝不阻断主流程** —— 每一项都有 try/catch，Promise 的用超时兜底，
 *      采集失败就当没这项，不抛错。
 *   3. **不含敏感内容** —— 只采设备/环境特征，不碰通讯录、不读文件、
 *      不截图页面（canvas 只画固定测试图案）。
 */
export interface DeviceProfilePayload {
  schema: number;
  collectedAt: string;
  [key: string]: unknown;
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    const v = fn();
    return v === undefined || v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

/** WebGL 的 vendor/renderer：显卡+驱动的组合，跨会话稳定、跨设备有区分度 */
function webglInfo(): Record<string, unknown> {
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl') ?? canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return { supported: false };
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      supported: true,
      vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      shadingLanguage: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxViewport: Array.from(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array),
    };
  } catch {
    return { supported: false };
  }
}

/** AudioContext 指纹：不同设备的音频栈有细微差异 */
async function audioTag(): Promise<string> {
  try {
    const Ctx = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (!Ctx) return '';
    const ctx = new Ctx(1, 44100, 44100);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = 10000;
    const comp = ctx.createDynamicsCompressor();
    osc.connect(comp);
    comp.connect(ctx.destination);
    osc.start(0);
    const buf = await ctx.startRendering();
    const data = buf.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) sum += Math.abs(data[i]);
    return fnv('audio|' + sum.toFixed(6));
  } catch {
    return '';
  }
}

/** 抽样检测常见字体是否存在：同系统相同、跨系统不同 */
function fontProbe(): string[] {
  const candidates = [
    'Arial', 'Helvetica', 'Times New Roman', 'Courier New', 'Verdana',
    'Microsoft YaHei', 'PingFang SC', 'Hiragino Sans GB', 'SimSun', 'SimHei',
    'Noto Sans CJK SC', 'WenQuanYi Micro Hei', 'Segoe UI', 'Roboto', 'San Francisco',
  ];
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return [];
    const base = 'monospace';
    const probe = (font: string) => {
      ctx.font = `16px ${base}`;
      const w0 = ctx.measureText('mmmmmmmmmmlli').width;
      ctx.font = `16px "${font}", ${base}`;
      return ctx.measureText('mmmmmmmmmmlli').width !== w0;
    };
    return candidates.filter(probe);
  } catch {
    return [];
  }
}

/**
 * 完整采集。返回的对象直接 POST 给服务端存档。
 * 所有异步项都有超时，最长 1.5 秒，绝不拖住页面。
 */
export async function collectDeviceProfile(): Promise<DeviceProfilePayload> {
  const nav = navigator as unknown as {
    userAgentData?: { brands?: { brand: string; version: string }[]; mobile?: boolean; platform?: string };
    deviceMemory?: number;
    maxTouchPoints?: number;
    platform?: string;
    vendor?: string;
    plugins?: { length: number };
    mimeTypes?: { length: number };
    connection?: { effectiveType?: string; downlink?: number; rtt?: number; saveData?: boolean; type?: string };
    pdfViewerEnabled?: boolean;
    hardwareConcurrency?: number;
  };
  const scr = screen;
  const uad = nav.userAgentData;

  const base: DeviceProfilePayload = {
    schema: 1,
    collectedAt: new Date().toISOString(),

    identity: {
      deviceId: deviceId(),
      deviceKey: deviceKey(),
    },

    ua: {
      userAgent: navigator.userAgent,
      appVersion: safe(() => navigator.appVersion, ''),
      platform: safe(() => nav.platform ?? '', ''),
      vendor: safe(() => nav.vendor ?? '', ''),
      product: safe(() => navigator.product, ''),
      uaData: uad
        ? {
            brands: uad.brands ?? [],
            mobile: uad.mobile ?? null,
            platform: uad.platform ?? '',
          }
        : null,
      webdriver: safe(() => (navigator as unknown as { webdriver?: boolean }).webdriver ?? false, false),
    },

    locale: {
      language: navigator.language,
      languages: safe(() => Array.from(navigator.languages ?? []), []),
      timeZone: safe(() => Intl.DateTimeFormat().resolvedOptions().timeZone ?? '', ''),
      timeZoneOffset: new Date().getTimezoneOffset(),
      localeFormat: safe(() => Intl.DateTimeFormat().resolvedOptions().locale ?? '', ''),
    },

    screen: {
      width: scr.width,
      height: scr.height,
      availWidth: scr.availWidth,
      availHeight: scr.availHeight,
      colorDepth: scr.colorDepth,
      pixelDepth: scr.pixelDepth,
      orientation: safe(() => scr.orientation?.type ?? '', ''),
      devicePixelRatio: safe(() => window.devicePixelRatio, 1),
      windowInner: [safe(() => window.innerWidth, 0), safe(() => window.innerHeight, 0)],
      windowOuter: [safe(() => window.outerWidth, 0), safe(() => window.outerHeight, 0)],
      screenCount: safe(() => (window as unknown as { screen?: unknown }) && 1, 1),
    },

    hardware: {
      hardwareConcurrency: safe(() => nav.hardwareConcurrency ?? 0, 0),
      deviceMemory: safe(() => nav.deviceMemory ?? 0, 0),
      maxTouchPoints: safe(() => nav.maxTouchPoints ?? 0, 0),
      touchEvent: safe(() => 'ontouchstart' in window, false),
      pointerEvent: safe(() => 'PointerEvent' in window, false),
      gamepad: safe(() => 'getGamepads' in navigator, false),
    },

    graphics: {
      webgl: webglInfo(),
      canvasTag: safe(canvasTag, ''),
    },

    capability: {
      cookieEnabled: safe(() => navigator.cookieEnabled, false),
      doNotTrack: safe(() => (navigator as unknown as { doNotTrack?: string }).doNotTrack ?? '', ''),
      pdfViewerEnabled: safe(() => nav.pdfViewerEnabled ?? null, null),
      plugins: safe(() => nav.plugins?.length ?? 0, 0),
      mimeTypes: safe(() => nav.mimeTypes?.length ?? 0, 0),
      localStorage: safe(() => typeof localStorage !== 'undefined', false),
      sessionStorage: safe(() => typeof sessionStorage !== 'undefined', false),
      indexedDB: safe(() => 'indexedDB' in window, false),
      serviceWorker: safe(() => 'serviceWorker' in navigator, false),
      webAssembly: safe(() => 'WebAssembly' in window, false),
      webRTC: safe(() => 'RTCPeerConnection' in window, false),
      bluetooth: safe(() => 'bluetooth' in navigator, false),
      usb: safe(() => 'usb' in navigator, false),
      serial: safe(() => 'serial' in navigator, false),
      nfc: safe(() => 'NDEFReader' in window, false),
      wakeLock: safe(() => 'wakeLock' in navigator, false),
      share: safe(() => 'share' in navigator, false),
      notification: safe(() => 'Notification' in window, false),
      geolocation: safe(() => 'geolocation' in navigator, false),
    },

    style: {
      colorScheme: safe(() => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'), ''),
      reducedMotion: safe(() => matchMedia('(prefers-reduced-motion: reduce)').matches, false),
      contrast: safe(() => matchMedia('(prefers-contrast: more)').matches, false),
      pwaStandalone: safe(() => matchMedia('(display-mode: standalone)').matches, false),
    },

    font: fontProbe(),

    network: nav.connection
      ? {
          effectiveType: nav.connection.effectiveType ?? '',
          downlink: nav.connection.downlink ?? null,
          rtt: nav.connection.rtt ?? null,
          saveData: nav.connection.saveData ?? null,
          type: nav.connection.type ?? '',
        }
      : null,

    page: {
      href: safe(() => location.href.split('?')[0], ''),
      origin: safe(() => location.origin, ''),
      referrer: safe(() => document.referrer, ''),
      visibility: safe(() => document.visibilityState, ''),
    },
  };

  // ---- 下面这些是异步的，各自独立超时，任何一项失败都不影响整体 ----
  const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([p.catch(() => fallback), new Promise<T>((res) => setTimeout(() => res(fallback), ms))]);

  const [audio, storage, media, battery] = await Promise.all([
    withTimeout(audioTag(), 1500, ''),
    withTimeout(
      (async () => {
        if (!navigator.storage?.estimate) return null;
        const est = await navigator.storage.estimate();
        return { quota: est.quota ?? null, usage: est.usage ?? null };
      })(),
      1500,
      null,
    ),
    withTimeout(
      (async () => {
        if (!navigator.mediaDevices?.enumerateDevices) return null;
        const devices = await navigator.mediaDevices.enumerateDevices();
        const count = (kind: string) => devices.filter((d) => d.kind === kind).length;
        return {
          audioinput: count('audioinput'),
          videoinput: count('videoinput'),
          audiooutput: count('audiooutput'),
          total: devices.length,
        };
      })(),
      1500,
      null,
    ),
    withTimeout(
      (async () => {
        const anyNav = navigator as unknown as {
          getBattery?: () => Promise<{ charging: boolean; level: number; chargingTime: number; dischargingTime: number }>;
        };
        if (!anyNav.getBattery) return null;
        const b = await anyNav.getBattery();
        return {
          charging: b.charging,
          level: b.level,
          chargingTime: b.chargingTime,
          dischargingTime: b.dischargingTime,
        };
      })(),
      1500,
      null,
    ),
  ]);

  base.audioTag = audio;
  base.storage = storage;
  base.mediaDevices = media;
  base.battery = battery;

  return base;
}
