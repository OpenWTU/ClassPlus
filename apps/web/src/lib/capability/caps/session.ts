/**
 * 原生会话接管。
 * ---------------------------------------------------------------------------
 * ## 为什么必须做这件事
 *
 * 全站用 `Authorization: Bearer`，token 存在网页的 **localStorage** 里。
 * 原生侧读不到 localStorage，而 access 只有 15 分钟 ——
 * 也就是说：App 一退到后台、网页被回收，原生就彻底没有凭证了。
 * 结果是通知轮询、到场证据上报、检查更新**全部静默失效**。
 *
 * 所以登录成功后必须把 access 交给原生，由它调
 * `POST /api/auth/app-session` 换一条**独立**会话（refresh 30 天）。
 *
 * ## 为什么是独立会话而不是共用
 *
 * ClassPlus 的 refresh 是严格轮换的：谁先刷新谁就把另一方踢死。
 * 网页与原生共用一条链，会出现"用着用着突然要重新登录"。
 * 服务端已经支持换独立会话（`/auth/app-session`），这里只是把它接上。
 *
 * ## 失败不阻塞
 *
 * 接管失败（网络抖动、服务端 5xx）只意味着"后台功能暂时不可用"，
 * 网页本身照常工作。所以这里返回 boolean，由调用方决定要不要重试，
 * 不抛异常、不弹窗。
 */

import { bridge, hasBridge, newReqId } from '../bridge';
import { host, isNativeShell } from '../host';

export interface AdoptResult {
  /** 是否把 token 交给了原生（不代表服务端换会话成功） */
  handed: boolean;
  /** 不接管的说明（非壳环境 / 桥不支持） */
  reason?: string;
}

/**
 * 把网页的 accessToken 交给原生，换一条独立会话。
 *
 * 幂等：同一个 token 重复调用无副作用（服务端只是再建一条会话）。
 * 所以可以在"每次拿到新 token"时无脑调用，不必去重。
 */
export function adoptSession(accessToken: string | null | undefined): AdoptResult {
  if (!accessToken) return { handed: false, reason: '没有可交给原生的令牌' };

  const h = host();
  if (!isNativeShell(h.kind)) {
    return { handed: false, reason: '当前不在原生壳内，无需接管' };
  }
  if (!hasBridge()) {
    return { handed: false, reason: '桥不可信' };
  }

  const b = bridge();
  const fn = b?.adoptSession as ((token: string, reqId: string) => void) | undefined;
  if (typeof fn !== 'function') {
    return { handed: false, reason: '当前壳版本不支持会话接管' };
  }

  try {
    fn.call(b, accessToken, newReqId());
    return { handed: true };
  } catch {
    return { handed: false, reason: '桥调用失败' };
  }
}

/**
 * 强制重建后台会话。
 *
 * 先清本地凭证再换 —— 用于「本地有 refresh 但服务端已失效」的情况
 * （在别的设备点了「退出所有设备」）。此时 `has` 仍为 true，
 * 普通 `adopt` 会跳过，只能走这条。
 */
export function rebuildSession(accessToken: string | null | undefined): AdoptResult {
  if (!accessToken) return { handed: false, reason: '没有可交给原生的令牌' };
  if (!isNativeShell()) return { handed: false, reason: '当前不在原生壳内' };
  if (!hasBridge()) return { handed: false, reason: '桥不可信' };
  const b = bridge();
  const fn = b?.rebuildSession as ((token: string, reqId: string) => void) | undefined;
  if (typeof fn !== 'function') return { handed: false, reason: '当前壳版本不支持强制重建' };
  try {
    fn.call(b, accessToken, newReqId());
    return { handed: true };
  } catch {
    return { handed: false, reason: '桥调用失败' };
  }
}

/** 原生侧是否已有可用的后台会话（设置页用来提示"后台通知未启用"） */
export function hasNativeSession(): boolean {
  if (!hasBridge()) return false;
  const b = bridge();
  const fn = b?.hasSession as (() => boolean) | undefined;
  if (typeof fn !== 'function') return false;
  try {
    return fn.call(b) === true;
  } catch {
    return false;
  }
}

/** 网页登出时清掉原生会话（否则手机丢了还能收通知） */
export function clearNativeSession(): void {
  if (!hasBridge()) return;
  const b = bridge();
  const fn = b?.clearSession as (() => boolean) | undefined;
  if (typeof fn !== 'function') return;
  try {
    fn.call(b);
  } catch {
    /* 清理失败不影响登出 */
  }
}
