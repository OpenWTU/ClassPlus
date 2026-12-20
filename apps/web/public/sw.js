/**
 * ClassPlus Service Worker
 * ---------------------------------------------------------------------------
 * 重构要点：
 * 1. 修复 `networkFirstShell()` 每次页面导航都串行发第二次 `fetch('/index.html')`
 *    导致 TTFB 翻倍的问题 —— 直接克隆本次 200 HTML 响应写入 SHELL_CACHE。
 * 2. 加固 `notificationclick` 跳转路径校验：仅允许同源相对路径，阻断外站跳转注入。
 */

const BUILD_ID = '__CP_BUILD_ID__';
const SHELL_CACHE = `cp-shell-${BUILD_ID}`;
const ASSET_CACHE = `cp-assets-${BUILD_ID}`;

const PRECACHE = ['/index.html'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(SHELL_CACHE);
        await cache.addAll(PRECACHE);
      } catch {
        // 预缓存失败不阻断安装
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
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

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname === '/ws') return;
  if (url.pathname === '/version.json') return;

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(req));
    return;
  }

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
    if (res.ok && res.status === 200 && res.type === 'basic') {
      cache.put(req, res.clone()).catch(() => {});
    }
    return res;
  } catch (err) {
    throw err;
  }
}

async function networkFirstShell(req) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await fetch(req);
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && res.status === 200 && res.type === 'basic' && contentType.includes('text/html')) {
      // SPA 任意导航路由返回的就是最新 index.html，直接克隆入缓存，不再发第二次网络请求
      cache.put('/index.html', res.clone()).catch(() => {});
    }
    return res;
  } catch {
    const shell = await cache.match('/index.html');
    if (shell) return shell;
    throw new Error('offline and no shell cached');
  }
}

/** 仅允许同源相对路径，防止恶意推送 payload 跳转到外部站点 */
function sanitizeNotificationTarget(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '/notices';
  const trimmed = raw.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed, self.location.origin);
    if (parsed.origin === self.location.origin) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    /* ignore */
  }
  return '/notices';
}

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
  const url = sanitizeNotificationTarget(payload.url);

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-96.png',
      data: { url },
      tag: payload.tag || undefined,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = sanitizeNotificationTarget(event.notification.data && event.notification.data.url);

  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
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
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((all) => {
      for (const c of all) c.postMessage({ type: 'PUSH_RESUBSCRIBE_NEEDED' });
    }),
  );
});
