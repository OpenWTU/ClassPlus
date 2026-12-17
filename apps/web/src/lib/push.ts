/**
 * 系统推送（Web Push）—— 前端订阅侧。
 *
 * ## 它能覆盖哪些宿主
 *
 * | 宿主 | 能不能用 | 原因 |
 * |---|---|---|
 * | Android 壳 | 走原生（前台服务轮询 / 后续接 FCM），**不注册 SW** | 壳里有自己的缓存与清理语义，两套会打架 |
 * | iOS 主屏 PWA | **能**，走 APNs | iOS 16.4+，且必须是「添加到主屏幕」后运行 |
 * | iOS Safari 标签页 | 不能 | 系统限制：只有主屏 App 才有 PushManager |
 * | 桌面浏览器 | 能 | 标准 Web Push |
 *
 * ## 为什么先问服务端要公钥
 *
 * VAPID 公钥是**部署期**才知道的（换了公钥，所有旧订阅都会作废）。
 * 所以不打包进前端 bundle，而是运行时 `GET /push/vapid-public-key`。
 * 返回空串说明服务端没配 —— 这时开关直接隐藏，不弹错误。
 */

import { api } from '@/lib/api';
import { deviceId } from '@/lib/device';
import { host, isNativeShell } from '@/lib/capability/host';

export type PushSupport =
  | 'ready' // 可以订阅
  | 'unsupported' // 这台设备/这个宿主没有 PushManager
  | 'not-installed' // iOS Safari 标签页：必须先添加到主屏
  | 'server-disabled' // 服务端没配 VAPID
  | 'denied'; // 用户在系统层拒绝了

export interface PushState {
  support: PushSupport;
  /** 已经订阅成功（浏览器侧有订阅且服务端已登记） */
  subscribed: boolean;
  /** 给用户看的一句话 */
  hint: string;
}

const SUBSCRIBE_CACHE = 'cp-push-subscribed';

/**
 * 只清理浏览器侧订阅，不访问 API。
 * 登出/401 时 token 可能已经不可用，但本机绝不能再继续接收上一个账号的推送。
 */
async function removeBrowserSubscription(): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) await sub.unsubscribe();
    }
  } catch {
    /* 浏览器/推送服务不可用时尽力而为 */
  } finally {
    try {
      localStorage.removeItem(SUBSCRIBE_CACHE);
    } catch {
      /* 隐私模式可能不可用 */
    }
  }
}

/** 登出/会话失效时调用：清掉本机推送订阅与“已开启”标记 */
export async function clearPushSubscription(): Promise<void> {
  await removeBrowserSubscription();
}

/**
 * base64url → ArrayBuffer（`applicationServerKey` 只吃 BufferSource）。
 *
 * 返回 `ArrayBuffer` 而不是 `Uint8Array`：TS 的 `BufferSource` 要求底层是
 * `ArrayBuffer`，而 `Uint8Array.buffer` 的类型是 `ArrayBufferLike`（可能含
 * SharedArrayBuffer），直接传会被拒绝。
 */
function urlBase64ToBytes(base64: string): ArrayBuffer {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalised = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(normalised);
  const buffer = new ArrayBuffer(raw.length);
  const view = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) view[i] = raw.charCodeAt(i);
  return buffer;
}

/**
 * 给「可能永远不返回」的浏览器 API 加超时。
 *
 * `pushManager.subscribe()` 会去连浏览器的推送服务（Chrome = Google FCM）。
 * 国内网络下 FCM 不可达时，这个 Promise **既不 resolve 也不 reject**，
 * 于是设置页那个开关点下去毫无反应 —— 用户只能反复点，永远等不到结果。
 * 所有可能卡死的步骤都必须有超时，才能把"没反应"变成一句能看懂的原因。
 */
function withTimeout<T>(p: Promise<T>, ms: number, reason: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(reason)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** 这台设备当前能不能推，纯探测，不发请求以外的事 */
export async function pushState(): Promise<PushState> {
  const kind = host().kind;

  /*
    壳内**不注册 SW**（`W-W-08`）：壳自带 clearHttpCache 会清 CacheStorage，
    两套缓存语义打架。壳的通知走原生通道，这里直接判不可用。
  */
  if (isNativeShell(kind)) {
    /*
      两个壳的成熟度不一样，提示必须分开：
      Android 壳有 `NotifyHelper`（轮询 + 系统通知），鸿蒙壳还没接 Push Kit ——
      对鸿蒙壳说"由系统通知接管"是**假话**，用户会等一个永远不来的提醒。
    */
    return {
      support: 'unsupported',
      subscribed: false,
      hint:
        kind === 'harmony_shell'
          ? '鸿蒙版的通知通道还在开发中，目前只有打开着页面时的站内提醒'
          : '壳内由系统通知接管（App 里的轮询会发系统通知）',
    };
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    const iosSafari = kind === 'ios_safari' && !host().standalone;
    return {
      support: iosSafari ? 'not-installed' : 'unsupported',
      subscribed: false,
      hint: iosSafari ? '先点「分享 → 添加到主屏幕」，再从主屏图标打开' : '这台设备不支持系统推送',
    };
  }

  const granted = typeof Notification !== 'undefined' ? Notification.permission : 'default';
  if (granted === 'denied') {
    /*
      浏览器一旦记下「拒绝」，`requestPermission()` 会**立刻**返回 denied，
      再也不会弹授权窗。所以这里必须给出恢复路径 —— 否则用户点开关毫无反应，
      只能看到一句「已拒绝」，永远修不好。
    */
    return {
      support: 'denied',
      subscribed: false,
      hint: '浏览器已阻止本站通知：点地址栏左侧图标 → 通知 → 允许，然后点右侧按钮重新检测',
    };
  }

  const { publicKey } = await api.get<{ publicKey: string }>('/push/vapid-public-key');
  if (!publicKey) {
    return { support: 'server-disabled', subscribed: false, hint: '服务端还没配置推送密钥' };
  }

  const reg = await navigator.serviceWorker.getRegistration();
  const existing = reg ? await reg.pushManager.getSubscription() : null;
  return {
    support: 'ready',
    subscribed: Boolean(existing) && localStorage.getItem(SUBSCRIBE_CACHE) === '1',
    hint: existing ? '已开启，锁屏也能收到' : '开启后不在 App 里也能收到通知',
  };
}

/** 订阅并把三件套上报给服务端（幂等：服务端按 deviceId 覆盖） */
export async function enablePush(): Promise<PushState> {
  const state = await pushState();
  if (state.support !== 'ready') return state;

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    /*
      「你拒绝了通知权限」是句废话 —— 用户看不到下一步。
      这里必须和 `pushState()` 用同一套可执行指引：去哪儿打开、回来点哪儿。
    */
    return {
      support: 'denied',
      subscribed: false,
      hint:
        permission === 'denied'
          ? '浏览器已阻止本站通知：点地址栏左侧图标 → 通知 → 允许，然后点右侧按钮重新检测'
          : '没等到授权结果：再点一次右侧按钮，或到浏览器站点设置里允许通知',
    };
  }

  const reg = await withTimeout(
    navigator.serviceWorker.register('/sw.js'),
    8_000,
    'Service Worker 注册超时',
  );
  await withTimeout(navigator.serviceWorker.ready, 8_000, 'Service Worker 未就绪');

  const { publicKey } = await api.get<{ publicKey: string }>('/push/vapid-public-key');

  let sub = await reg.pushManager.getSubscription().catch(() => null);
  if (!sub) {
    try {
      sub = await withTimeout(
        reg.pushManager.subscribe({
          /*
            `userVisibleOnly` 必须是 true：Chrome 只允许「每条推送都要有可见通知」的用法，
            设成 false 会直接抛错。这也符合产品语义 —— 推送就是给人看的。
          */
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToBytes(publicKey),
        }),
        /*
          30 秒：向推送服务注册正常只要 1-3 秒，但 Chrome 走 Google FCM，
          国内网络下实测可能十几秒才回来（先超时、再重试就"突然就绪"）。
          所以既不能无限等（按钮会像坏了一样），也不能卡太死（会误报不可用）。
        */
        30_000,
        'CHROME_PUSH_SERVICE_TIMEOUT',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'CHROME_PUSH_SERVICE_TIMEOUT') {
        return {
          support: 'unsupported',
          subscribed: false,
          hint: '推送服务注册超时（Chrome 要走 Google FCM，国内常很慢）：换个网络后点按钮重新检测，或直接用 App 内通知',
        };
      }
      return { support: 'unsupported', subscribed: false, hint: `订阅失败：${msg.slice(0, 60)}` };
    }
  }

  const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    return { support: 'unsupported', subscribed: false, hint: '订阅信息不完整，换个浏览器试试' };
  }

  await api.post('/push/subscribe', {
    platform: 'web',
    deviceId: deviceId(),
    subscription: { endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth },
  });

  localStorage.setItem(SUBSCRIBE_CACHE, '1');
  return { support: 'ready', subscribed: true, hint: '已开启，锁屏也能收到' };
}

/**
 * 订阅被浏览器轮换后（SW 的 `pushsubscriptionchange` → 页面收到
 * `PUSH_RESUBSCRIBE_NEEDED`）重新登记。
 *
 * 背景：iOS（Safari）与 Chrome 都会在特定时候（系统更新、重装 PWA、
 * 浏览器清理）换掉 push endpoint 与 p256dh/auth。换完之后旧订阅仍留在
 * 服务端 —— 之后所有推送都会被推送网关拒绝，而用户界面显示"已开启"。
 * 只有重新把新订阅 POST 给服务端，才恢复。
 *
 * 只在"用户自己开过通知"（本地标记）时才做，未开启过的设备不打扰。
 */
export async function resubscribePush(): Promise<void> {
  try {
    if (isNativeShell(host().kind)) return;
    if (typeof localStorage === 'undefined' || localStorage.getItem(SUBSCRIBE_CACHE) !== '1') return;
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;

    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return;

    let sub = await reg.pushManager.getSubscription().catch(() => null);
    if (!sub) {
      /* 订阅本身也没了：只有在仍获授权时才重新订阅（iOS 不允许静默弹授权箱） */
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      const { publicKey } = await api.get<{ publicKey: string }>('/push/vapid-public-key');
      if (!publicKey) return;
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToBytes(publicKey),
      });
    }

    const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) return;

    await api.post('/push/subscribe', {
      platform: 'web',
      deviceId: deviceId(),
      subscription: { endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth },
    });
  } catch {
    /* 尽力而为；下次打开页面/再次切换开关还能补 */
  }
}

/** 关掉通知：先撤服务端登记，再取消浏览器订阅 */
export async function disablePush(): Promise<PushState> {
  let serverError: unknown;
  try {
    await api.del('/push/subscribe', { body: { deviceId: deviceId() } });
  } catch (err) {
    serverError = err;
  }
  // 即使服务端撤登记失败，也不能让旧订阅继续留在这台设备上。
  await removeBrowserSubscription();
  if (serverError) throw serverError;
  return { support: 'ready', subscribed: false, hint: '已关闭，通知只在本站内提醒' };
}
