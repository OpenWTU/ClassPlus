/**
 * ClassPlus Service Worker
 * ---------------------------------------------------------------------------
 * ## 它只在一种宿主上注册
 *
 * `host().kind === 'android_shell'` 时**不注册**（`W-W-08`）。
 * 原因：壳有自己的 `clearHttpCache()`，会清 CacheStorage；两套缓存语义打架，
 * 结果是"用户点了清缓存但页面还是旧的"或者"清了之后离线直接白屏"。
 * 壳内的更新走 APK 自升级，不走 SW。
 *
 * ## 缓存策略只管三件事
 *
 * | 资源 | 策略 | 为什么 |
 * |---|---|---|
 * | navigation / `index.html` | network-first，失败回 shell | 壳必须最新，否则旧 index 指旧 hash → 白屏 |
 * | `/assets/*`（hash 文件名） | cache-first，永久 | 内容 immutable，换版本靠改名 |
 * | `/api/*` | **完全不碰**（不 respondWith） | 签到/权限数据绝不能过期 |
 *
 * `/api/` 必须直接 `return` 而不是 `respondWith(fetch(...))` —— 一旦接管，
 * 接口的错误响应也会被缓存在某些实现里，表现是"断网后还能看到旧数据"，
 * 那比白屏更危险（学生会以为签到成功了）。
 *
 * ## 首次安装不预缓存 17 个路由
 *
 * 当前没有路由级 code-split，预缓存全部等于把 1.9MB 塞进 Cache Storage。
 * 移动端 Safari 的配额是 50MB 量级，一次塞 1.9MB 没必要（`W-O-12`）。
 * 只缓存 `index.html` + 首屏 CSS/JS，其余首次访问时按需进 `assets` 缓存。
 */

/* 构建号由 Vite 插件在打包时替换（见 vite.config.ts 的 injectBuildId） */
const BUILD_ID = '__CP_BUILD_ID__';
const SHELL_CACHE = `cp-shell-${BUILD_ID}`;
const ASSET_CACHE = `cp-assets-${BUILD_ID}`;

/** 预缓存清单：只要壳和它的入口资源，路由不预取 */
const PRECACHE = ['/index.html'];

/* -------------------------------------------------------------------------- */
/* 安装 / 激活                                                                 */
/* -------------------------------------------------------------------------- */

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(SHELL_CACHE);
        await cache.addAll(PRECACHE);
      } catch {
        /**
         * 预缓存失败**不 reject**（`W-W-04`）：宁可没有离线能力，
         * 也不能因为一次网络抖动就让 PWA 装不上。
         */
      }
      // 不自动 skipWaiting —— 等用户在"新版本已就绪"提示条上点刷新
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // 清掉旧构建的缓存（含上一次的 shell 与 assets）
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => (k.startsWith('cp-shell-') || k.startsWith('cp-assets-')) && !k.endsWith(BUILD_ID))
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

/* -------------------------------------------------------------------------- */
/* 消息：页面请求跳过等待                                                       */
/* -------------------------------------------------------------------------- */

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

/* -------------------------------------------------------------------------- */
/* fetch                                                                       */
/* -------------------------------------------------------------------------- */

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // 跨域一律不接管（MinIO 预签名直链、联通云盘 CDN、Casdoor 都不该被缓存）
  if (url.origin !== self.location.origin) return;

  // 接口：完全放手。**不要** respondWith。
  if (url.pathname.startsWith('/api/')) return;

  // 实时通道（P1 的 /ws）也不碰
  if (url.pathname === '/ws') return;

  // 版本探测：必须每次回源，否则永远发现不了新版本
  if (url.pathname === '/version.json') return;

  // hash 资源：cache-first
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(req));
    return;
  }

  // 导航请求（含 `/`、`/checkin`、`/notices`…）：network-first，回落到 shell
  if (req.mode === 'navigate') {
    event.respondWith(networkFirstShell(req));
    return;
  }
});

async function cacheFirst(req) {
  const cache = await caches.open(ASSET_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    // 只缓存成功的完整响应（206 分片、opaque 都不缓存）
    if (res.ok && res.status === 200 && res.type === 'basic') {
      cache.put(req, res.clone()).catch(() => {});
    }
    return res;
  } catch (err) {
    // 离线且没缓存 → 让浏览器自己报错（不伪造响应）
    throw err;
  }
}

async function networkFirstShell(req) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await fetch(req);
    /**
     * 导航成功时把**响应本身**缓存成 `/index.html` 的副本不靠谱
     * （不同路由返回同一个 index.html，缓存 `req` 会产生一堆重复条目）。
     * 这里只刷新 shell 条目，导航响应直接返回给浏览器。
     */
    if (res.ok && res.status === 200) {
      // 顺便刷新 shell：下次离线时用最新的 index.html
      const shell = await fetch('/index.html', { cache: 'no-store' }).catch(() => null);
      if (shell && shell.ok) cache.put('/index.html', shell.clone()).catch(() => {});
    }
    return res;
  } catch {
    const shell = await cache.match('/index.html');
    if (shell) return shell;
    throw new Error('offline and no shell cached');
  }
}

/* -------------------------------------------------------------------------- */
/* Web Push（P1 阶段启用；后端契约见 docs/mobile/03-platform.md）                */
/* -------------------------------------------------------------------------- */

/**
 * 注意：这里先写好处理器，但**不主动订阅**。
 * 订阅时机由页面在用户主动点「开启通知」后调 `pushManager.subscribe`，
 * 首屏绝不请求权限（`W-W-12`）。
 */
self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'ClassPlus', body: event.data.text() };
  }
  const title = payload.title || 'ClassPlus';
  const body = payload.body || '';
  const url = payload.url || '/notices';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-96.png',
      // data.url 必须有 —— 点击时要靠它决定跳哪
      data: { url },
      tag: payload.tag || undefined,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/notices';

  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // 优先聚焦已开着的同源窗口，避免开一堆标签
      for (const client of all) {
        if (new URL(client.url).origin === self.location.origin) {
          await client.focus();
          if ('navigate' in client) {
            try {
              await client.navigate(target);
            } catch {
              /* 某些浏览器不允许 navigate，忽略 */
            }
          }
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  // 订阅过期（浏览器轮换 endpoint）→ 重新订阅并上报，由页面侧完成
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((all) => {
      for (const c of all) c.postMessage({ type: 'PUSH_RESUBSCRIBE_NEEDED' });
    }),
  );
});
