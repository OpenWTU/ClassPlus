/**
 * 扫码结果统一反馈（浮窗 + 振动）。
 *
 * 入口只有 `emitScanFeedback`：
 *   1. 通知页面里的 ScanFeedbackOverlay 显示浮窗（浏览器/旧壳/新壳兜底都可见）
 *   2. 优先调用原生 `qrFeedback`（BRIDGE_VERSION >= 4）：
 *      - 原生扫码页还开着 → 在扫码页内显示浮层 + 原生振动（批量扫码主路径）
 *      - 原生扫码页已关闭 → 原生侧振动（个人扫码成功页）
 *   3. 原生没有处理（浏览器 / 旧 APK）→ 退化为 navigator.vibrate
 */
import { caps } from '@/lib/capability';

export type ScanFeedbackKind = 'success' | 'info' | 'warning' | 'error';

export interface ScanFeedbackEvent {
  id: number;
  kind: ScanFeedbackKind;
  message: string;
}

const listeners = new Set<(event: ScanFeedbackEvent) => void>();
let seq = 0;

function vibrateFor(kind: ScanFeedbackKind): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    const pattern =
      kind === 'success'
        ? [38, 55, 38]
        : kind === 'warning'
          ? [90]
          : kind === 'error'
            ? [70, 50, 70]
            : [30];
    navigator.vibrate(pattern);
  } catch {
    /* 部分浏览器/WebView 不支持或受用户手势限制，忽略 */
  }
}

export function emitScanFeedback(kind: ScanFeedbackKind, message: string): void {
  const text = message.trim();
  if (!text) return;
  const event: ScanFeedbackEvent = { id: ++seq, kind, message: text };
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch {
      /* 单个监听器出错不影响其他反馈 */
    }
  }
  let handled = false;
  try {
    handled = caps.qr.feedback(kind, text);
  } catch {
    handled = false;
  }
  if (!handled) vibrateFor(kind);
}

export function subscribeScanFeedback(listener: (event: ScanFeedbackEvent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
