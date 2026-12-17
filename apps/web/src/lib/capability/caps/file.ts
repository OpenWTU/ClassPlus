/**
 * A5 文件下载 / A4 文件选择。
 *
 * ## 下载为什么这么绕
 *
 * `blob + <a download>` 在桌面能用，在**移动端 WebView 里静默失败**：
 * WebView 只接管真实网络请求触发的下载（`DownloadListener`），`blob:` URL
 * 不产生请求 → 没有任何回调 → 不报错、不落盘。iOS 主屏 PWA 下 `a[download]`
 * 也有已知缺陷。微信则直接拦截。
 *
 * 所以下载分三档，顺序不能反：
 *  1. **原生桥**（Android 壳）→ 系统下载器，能落进「下载」目录、有进度通知
 *  2. **真实直链 + `<a href>`**（浏览器 / iOS）→ 平台自己处理
 *  3. **明确告知用户怎么手动做**（微信）→ 引导「在浏览器打开」
 *
 * 后端已经提供直链（`/files/download-url`、`export.xlsx?as=url`），
 * 这里的职责只是**把链接交给正确的通道**。
 */

import { callAsync, bridge, hasBridge } from '../bridge';
import { host } from '../host';
import { capabilities } from '../probe';

export interface DownloadOutcome {
  /** 实际用了哪条通道 */
  via: 'native' | 'anchor' | 'none';
  /** 给用户看的文案（成功态也返回，避免调用方各写一套） */
  message: string;
}

/** 微信里的统一说明（`W-A-38`） */
const WECHAT_DOWNLOAD_HINT = '微信里不能直接下载。点右上角「…」→「在浏览器打开」后再下载。';

function absolute(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}${url.startsWith('/') ? '' : '/'}${url}`;
}

/**
 * 壳内下载：走桥，结果异步到 `__cpNative.download`。
 *
 * 返回 `null` 表示「桥这条路走不通」，调用方继续往下走 anchor。
 */
function downloadViaNative(
  url: string,
  name: string,
  onResult?: (outcome: DownloadOutcome) => void,
): DownloadOutcome | null {
  const b = bridge();
  if (!b || typeof b.downloadFile !== 'function') return null;

  const call = callAsync<DownloadOutcome>(
    'download',
    10_000,
    (reqId) => {
      (b.downloadFile as (r: string, u: string, n: string) => void)(reqId, url, name);
    },
    (payload, reqId) => {
      const p = payload as { reqId?: string; ok?: boolean; error?: string } | undefined;
      if (!p || typeof p !== 'object' || p.reqId !== reqId) return undefined;
      return p.ok === true
        ? { via: 'native' as const, message: `已保存：${name}` }
        : { via: 'native' as const, message: p.error || '保存失败，请重试' };
    },
    { via: 'native', message: '下载超时，请到「文件管理」里看看，或重试' },
  );

  if (onResult) {
    void call.result.then(onResult);
  }
  return { via: 'native', message: `正在下载：${name}` };
}

/** 浏览器路径：真实 `<a href>` */
function downloadViaAnchor(url: string, name: string): DownloadOutcome {
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch {
    return { via: 'none', message: '当前环境不能下载，请复制链接到浏览器打开' };
  }

  // 文案按宿主说人话（`W-A-37`：iOS 必须说清去哪儿找）
  if (host().ios) {
    return { via: 'anchor', message: '已保存到「文件」App，可在「下载」里找到' };
  }
  return { via: 'anchor', message: `已开始下载：${name}` };
}

/**
 * 触发下载。三档自动降级，**永远不会抛**。
 *
 * @param url      后端给的直链（相对或绝对）
 * @param name     建议文件名（仅兜底档有用；服务端 `Content-Disposition` 优先）
 * @param onResult 壳内才用：原生下载完成/失败后的回调。
 *                 不传则 fire-and-forget（壳自己会弹系统进度通知）。
 */
export function download(
  url: string,
  name: string,
  onResult?: (outcome: DownloadOutcome) => void,
): DownloadOutcome {
  const target = absolute(url);
  const caps = capabilities();

  // 微信：不做任何尝试，直接给指引（`blob` 静默失败，`<a href>` 被拦）
  if (caps.hostKind === 'wechat') {
    return { via: 'none', message: WECHAT_DOWNLOAD_HINT };
  }

  // ① 原生桥
  if (caps.hostKind === 'android_shell' && hasBridge()) {
    const viaNative = downloadViaNative(target, name, onResult);
    if (viaNative) return viaNative;
    // 桥在但没实现 downloadFile → 落到 anchor（下载能力预检已标 no，这里只是保险）
  }

  // ②/③ 真实直链
  return downloadViaAnchor(target, name);
}

/* -------------------------------------------------------------------------- */
/* A4 文件选择                                                                 */
/* -------------------------------------------------------------------------- */

export interface PickFileResult {
  /** 原生桥返回的 URI 列表；网页 `<input>` 路径不走这里 */
  uris: string[];
  names: string[];
}

/**
 * 用**原生选择器**选文件（仅 Android 壳，且桥实现了 `pickFile`）。
 *
 * 这是 `onShowFileChooser` 的进阶方案：`<input type=file>` 在 WebView 里
 * 需要宿主实现 `onShowFileChooser` 才有反应，而原生选择器直接调
 * `ACTION_OPEN_DOCUMENT`，可控性更好、还能拿到真实 URI。
 *
 * 首批可以不接（用 `<input>` + `onShowFileChooser` 就够）。
 * 返回 `null` 表示「这个环境没有原生选择器」，调用方退回 `<input>`。
 */
export function pickFileNative(accept = '*/*', multiple = false): Promise<PickFileResult> | null {
  const b = bridge();
  if (!b || typeof b.pickFile !== 'function') return null;

  const call = callAsync<PickFileResult>(
    'filePicked',
    5 * 60_000, // 用户在系统选择器里可能停很久
    (reqId) => {
      (b.pickFile as (r: string, a: string, m: boolean) => void)(reqId, accept, multiple);
    },
    (payload, reqId) => {
      const p = payload as { reqId?: string; uris?: unknown; names?: unknown } | undefined;
      if (!p || typeof p !== 'object' || p.reqId !== reqId) return undefined;
      const uris = Array.isArray(p.uris)
        ? p.uris.filter((u): u is string => typeof u === 'string')
        : [];
      const names = Array.isArray(p.names)
        ? p.names.filter((n): n is string => typeof n === 'string')
        : [];
      return { uris, names };
    },
    { uris: [], names: [] },
  );
  return call.result;
}

/** 当前宿主能不能可靠地选文件 */
export function canPickFile(): boolean {
  return capabilities().filePick !== 'no';
}

/** 壳内是否自报了 `pickFile`（决定是否优先用原生选择器） */
export function hasNativePicker(): boolean {
  const b = bridge();
  return Boolean(b && typeof b.pickFile === 'function');
}

/**
 * 触发网页 `<input type=file>`（唯一在浏览器里可靠的选文件方式）。
 *
 * 用户点「取消」时 `change` 不会触发 —— 不补 `cancel` 事件，Promise 永远挂着，
 * 调用方的 loading 态永久卡住。这是 `W-A-35` 记下的坑。
 */
export function pickFileViaInput(accept = '*/*', multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    document.body.appendChild(input);

    let settled = false;
    const finish = (files: File[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };

    input.addEventListener('change', () => finish(Array.from(input.files ?? [])));
    input.addEventListener('cancel', () => finish([]));

    input.click();
  });
}
