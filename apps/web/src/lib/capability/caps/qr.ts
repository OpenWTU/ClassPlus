/**
 * 原生 WeChatQRCode 扫码桥（Android 壳 BRIDGE_VERSION >= 3）。
 *
 * 相机权限/设备选择/预览/手电/触摸缩放/扫描页全部由开源库
 * `jenly1314/WeChatQRCode + CameraScan` 原生实现；这里只做 JS 两端协议：
 *   startQrScan(reqId) / stopQrScan(reqId) / onNative('qr')
 */
import { callBool, callSync, bridge } from '../bridge';
import { onNative } from '../events';

export type NativeScanFeedbackKind = 'success' | 'info' | 'warning' | 'error';

export interface NativeQrEvent {
  reqId: string;
  type: 'result' | 'closed' | 'error';
  results: string[];
  message?: string;
}

export function nativeQrSupported(): boolean {
  const b = bridge();
  if (!b) return false;
  const version = Number(callSync<number>('bridgeVersion', 0));
  return version >= 3 && typeof b.startQrScan === 'function' && typeof b.stopQrScan === 'function';
}

export function startNativeQrScan(reqId: string): boolean {
  if (!reqId) return false;
  return callBool('startQrScan', reqId);
}

export function stopNativeQrScan(reqId: string): void {
  if (!reqId) return;
  const b = bridge();
  if (!b) return;
  const fn = b.stopQrScan;
  if (typeof fn !== 'function') return;
  try {
    fn.call(b, reqId);
  } catch {
    /* 停止失败不影响 Web 状态 */
  }
}

export function onNativeQrEvent(handler: (event: NativeQrEvent) => void): () => void {
  return onNative('qr', (payload) => {
    if (!payload || typeof payload !== 'object') return;
    const data = payload as Record<string, unknown>;
    if (typeof data.reqId !== 'string') return;
    const type = data.type === 'result' || data.type === 'closed' || data.type === 'error' ? data.type : null;
    if (!type) return;
    const raw = Array.isArray(data.results) ? data.results : [];
    const results = raw.filter((v): v is string => typeof v === 'string' && v.length > 0);
    handler({
      reqId: data.reqId,
      type,
      results,
      message: typeof data.message === 'string' ? data.message : undefined,
    });
  });
}


/**
 * 原生扫码结果反馈（BRIDGE_VERSION >= 4）。
 * 原生扫码页打开时在页内显示浮层并振动；页面已关闭时原生仅振动，浮窗由网页显示。
 * 返回 false 表示旧壳/浏览器未处理，调用方自行兜底。
 */
export function sendNativeQrFeedback(kind: NativeScanFeedbackKind, message: string): boolean {
  const b = bridge();
  if (!b) return false;
  const version = Number(callSync<number>('bridgeVersion', 0));
  if (version < 4 || typeof b.qrFeedback !== 'function') return false;
  return callBool('qrFeedback', kind, message);
}
