/**
 * 统一下载能力
 * ---------------------------------------------------------------------------
 * ## 为什么不能继续用 `blob + a[download]`
 *
 * 全站原来三处下载都是这个写法：
 *
 * ```ts
 * const res = await api.response('GET', ...)
 * const url = URL.createObjectURL(await res.blob())
 * const a = document.createElement('a'); a.href = url; a.download = name; a.click()
 * ```
 *
 * 桌面浏览器上没问题。**在移动端 WebView 里是静默失败的**：
 *
 *   · Android WebView 只接管「真实网络请求」触发的下载（`DownloadListener`），
 *     `blob:` URL 不产生请求 → 没有任何回调 → 不报错、不落盘、用户以为点了没反应
 *   · iOS 主屏 PWA（standalone）下 `a[download]` 的支持一直有缺陷，
 *     同样可能静默失败
 *
 * 而且这条路还有个隐性代价：文件要先整个读进内存再转 blob，
 * 考勤 Excel 几十 KB 无所谓，班务区的大附件就很浪费。
 *
 * ## 现在的做法
 *
 * 后端给一个**免鉴权的短时效直链**，前端只负责把它交给平台去下载：
 *
 * | 场景 | 后端端点 | 拿到的 url |
 * |---|---|---|
 * | 班务文件 / 通知附件 | `GET /files/download-url` | MinIO 预签名 / 云盘 CDN / 本地 HMAC 签名 |
 * | 考勤 Excel（动态生成） | `GET /activities/:id/export.xlsx?as=url` | `/api/download/<ticket>` |
 *
 * 拿到 url 之后三档降级：
 *
 *   1. **有原生桥**（Android 壳）→ 交给 `ClassPlusNative.downloadFile(url, name)`，
 *      由原生走系统下载器，能落进「下载」目录、有进度通知
 *   2. **能开新标签**（桌面 / 手机浏览器）→ `window.open(url)` 或点一个真实 `<a href>`
 *   3. **兜底** → 创建隐藏 `<a href download>` 并 click（老浏览器 / 奇怪的内嵌浏览器）
 *
 * 注意第 3 档在 WebView 里依然可能失败 —— 所以**能力探测顺序不能反**。
 */

import { API_BASE } from '@/lib/api';
import { caps } from './capability';
import { isNativeShell } from './capability/host';

/** 后端 `/files/download-url` 的返回 */
export interface DownloadLink {
  url: string;
  name: string;
  mime?: string;
  /** 秒；0 = 不过期（联通云盘 CDN 直链） */
  expiresIn?: number;
}

/** 是否在 ClassPlus 原生壳里（Android）。
 *  判定见 docs/mobile/02-web-adaptation.md §3：**不能只看对象存在** ——
 *  桥对非站内页面也会注入，必须同时校验 isTrusted()。
 *  壳还没做出来时这里恒为 false，全部走网页降级路径。 */
/**
 * 原生桥下载能力 —— **统一走 capability 门面**（2026-12-09 安全审查 H2）。
 *
 * ## 原来这里自建了一套判定
 *
 * ```
 * const bridge = w.ClassPlusNative;
 * if (!bridge) return null;
 * if (typeof bridge.isTrusted === 'function' && !bridge.isTrusted()) return null;
 * return bridge;   // ← 没有 bridgeVersion，isTrusted 缺失时直接放行
 * ```
 *
 * 两处退化：缺 `bridgeVersion` 检查、`isTrusted` 缺失即通过。
 * 而项目自己立的铁律是"`ClassPlusNative` 字面量只允许出现在
 * `lib/capability/` 里" —— 这里破了例，并且复制了一份更弱的门禁。
 *
 * `downloadFile` 是全仓唯一"静默副作用"入口：无提示排队下载任意 URL
 * 到公共 Downloads 目录。旧壳（只有 `window.Android`、无 `isTrusted`）
 * 在这套判定下会被当成"有桥"，于是第三方页面也能触发。
 *
 * 现在直接查 capability 层暴露的能力位，判定只有一处。
 */

/**
 * 把后端给的 url 补成绝对地址。
 *
 * 三种形态：
 *   · `https://minio.../...`  → 原样返回（跨域预签名）
 *   · `/api/download/xxx`    → 拼当前 origin
 *   · `/files/raw?...`       → 拼 `API_BASE` 前缀（后端本地存储模式返回的是去掉 /api 的路径）
 */
export function resolveDownloadUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  // 后端有些地方返回 `/files/raw?...`（不带 /api），有些返回 `/api/download/...`
  const path = url.startsWith('/api/') ? url : `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`;
  return `${origin}${path}`;
}

/**
 * 触发下载。
 *
 * @param url  后端给的直链（相对或绝对都行）
 * @param name 建议文件名（仅在兜底档有用；服务端 Content-Disposition 优先）
 * @returns    实际使用的通道，方便调用方打日志/提示
 */
export function triggerDownload(
  url: string,
  name: string,
): 'native' | 'anchor' {
  const absolute = resolveDownloadUrl(url);

  /**
   * ① 原生桥：交给系统下载器，能落进「下载」目录。
   *
   * 走 capability 门面（`caps.file.download`），不再自己判桥 ——
   * 信任判定只在 `lib/capability/` 一处，这里复用它的结论。
   * 见文件顶部关于 H2 的说明。
   */
  if (isNativeShell() && caps.file.downloadSupported) {
    try {
      caps.file.download(absolute, name);
      return 'native';
    } catch {
      /* 桥抛异常 → 落到网页路径 */
    }
  }

  // ②/③ 网页路径。
  // 不在这里用 window.open：移动端浏览器会拦截非用户手势触发的 open，
  // 而调用方通常是在 async 回调里（await 之后手势上下文已经丢了）。
  // 直接造一个真实 <a> 并 click，是唯一在各浏览器都稳的写法。
  const a = document.createElement('a');
  a.href = absolute;
  a.download = name;
  // 跨域时 download 属性会被忽略，但服务端已设 Content-Disposition: attachment，
  // 所以仍然会走下载而不是导航。
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  return 'anchor';
}