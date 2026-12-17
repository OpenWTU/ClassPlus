/**
 * 网页 → App 的唤起与跳转。
 *
 * ## 三种链接各自的用途
 *
 * | 形式 | 何时用 | 没装 App 时 |
 * |---|---|---|
 * | `https://…/app/xxx` | **首选**。分享、群消息、二维码都用它 | 落到网页的 `/app/*` 路由，被重定向回 `/xxx` |
 * | `classplus://open?path=/xxx` | 网页内点「在 App 中打开」 | 回退到 https 形式 |
 * | 直接站内路由 `/xxx` | 浏览器内跳转 | —— |
 *
 * 为什么首选 https：微信内置浏览器会**屏蔽自定义 scheme**（点了没反应），
 * 而 https 链接一定能点开；装了 App 的机器由 App Links 接管，体验一样。
 *
 * ## 为什么唤起要「先跳 scheme 再兜底」
 *
 * 自定义 scheme 没有可靠的失败回调：`location.href = 'classplus://…'` 在
 * 没装 App 时既不报错也不跳转。业界通用做法是设一个定时器，
 * 若在这段时间内页面仍在（`visibilityState` 没变成 hidden），就认定唤起失败，
 * 改跳下载/网页版。
 */

import { host } from '@/lib/capability/host';

/** 站内相对路径 → 规范化的 `/xxx` 形式 */
function normalise(path: string): string {
  if (!path) return '/';
  return path.startsWith('/') ? path : `/${path}`;
}

/** 可分享、可被 App Links 接管的 https 链接（装没装 App 都能用） */
export function appLink(path: string): string {
  return `${window.location.origin}/app${normalise(path)}`;
}

/**
 * Android 浏览器专用的 `intent://` 链接。
 *
 * ## 为什么不能只靠 `classplus://`
 *
 * Chrome 对未知 scheme 的处理是「静默失败」：既不报错也不跳转，
 * 用户看到的就是"点了没反应"。`intent://` 是 Chrome 认识的标准形式，
 * 里面可以带 `S.browser_fallback_url` —— **没装 App 时由浏览器自己回退**，
 * 不需要我们用定时器猜。
 *
 * 语法是 Chrome 的私有扩展（Intent URI），只在 Android 浏览器里有效。
 */
export function intentLink(path: string): string {
  const inner = normalise(path);
  const fallback = encodeURIComponent(appLink(inner));
  return (
    `intent://open?path=${encodeURIComponent(inner)}` +
    `#Intent;scheme=classplus;package=cn.lizishuo.classplus;` +
    `S.browser_fallback_url=${fallback};end`
  );
}

/** 自定义 scheme 链接（只在网页内主动唤起时用） */
export function schemeLink(path: string): string {
  return `classplus://open?path=${encodeURIComponent(normalise(path))}`;
}

/**
 * 在网页里唤起 App，失败则按 `fallback` 处理。
 *
 * 返回 `true` 表示"看起来跳走了"（页面被切到后台）；
 * `false` 表示大概率没装 App。
 */
export type OpenAppResult = 'opened' | 'not-installed' | 'already-in-app' | 'unsupported-host';

export async function openApp(
  path: string,
  options?: { timeoutMs?: number },
): Promise<OpenAppResult> {
  /*
    壳内不用唤起自己；iOS 上没有这个 App（走 PWA），直接返回。
    这两条判断放在最前面，避免无意义的定时器与白屏闪烁。
  */
  const kind = host().kind;
  if (kind === 'android_shell') return 'already-in-app';
  if (kind === 'ios_pwa' || kind === 'ios_safari' || kind === 'ipad') return 'unsupported-host';

  /*
    Android 浏览器走 `intent://`：浏览器自己处理"没装就回退"，
    比我们自己用定时器猜 `visibilityState` 可靠得多。
    这种形式没有返回值，所以直接报 opened，真正的结果由系统决定。
  */
  if (kind === 'android_browser') {
    window.location.href = intentLink(path);
    return 'opened';
  }

  /*
    桌面与其他浏览器：没有 Android App 可唤起。
    这里不再无意义地试 scheme —— 桌面点一下弹个"没找到应用"的对话框很吵。
  */
  if (kind === 'desktop') return 'unsupported-host';

  const timeout = options?.timeoutMs ?? 1500;
  const before = document.visibilityState;

  window.location.href = schemeLink(path);
  await new Promise((r) => setTimeout(r, timeout));

  // 跳到别的 App 时本页会进入 hidden；还在前台就当唤起失败
  return document.visibilityState !== before ? 'opened' : 'not-installed';
}

/**
 * 复制可分享链接（群消息里发的应该是 https 形式，不是 scheme）。
 *
 * 用 `navigator.clipboard` 优先，失败退回 `execCommand` ——
 * 微信内置浏览器与部分国产 WebView 不支持前者。
 */
export async function copyAppLink(path: string): Promise<boolean> {
  const link = appLink(path);
  try {
    await navigator.clipboard.writeText(link);
    return true;
  } catch {
    try {
      const el = document.createElement('textarea');
      el.value = link;
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(el);
      return ok;
    } catch {
      return false;
    }
  }
}
