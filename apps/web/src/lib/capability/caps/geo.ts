/**
 * A3 定位 —— 只做**文案分流**，不重复实现取数。
 *
 * `features/checkin/geo.ts` 里 `locate()` 已经把
 * `getCurrentPosition` Promise 化并做了 6 种 `kind` 分类
 * （`unsupported` / `insecure` / `denied` / `timeout` / `unavailable` / `outside`），
 * 围栏判定也在服务端。这里**不重写**那套。
 *
 * 唯一要修的是 `denied` 的说话方式（`W-A-34`）：
 *
 *   浏览器里 → 「点地址栏左侧的锁形图标，把位置改成允许」
 *   App 里   → **这句话是废话**，App 没有地址栏。必须说
 *              「到 系统设置 → 应用 → 权限 → 位置信息 里允许」
 *
 * 这是本项目里最容易犯的一类错误：复用了浏览器的文案，而场景已经变了。
 */

import { host } from '../host';
import { capabilities } from '../probe';
import { openSettings } from './misc';

export interface GeoGuidance {
  /** 主标题 */
  title: string;
  /** 正文说明，包含怎么修 */
  message: string;
  /** 是否提供一个「去设置」按钮 */
  canOpenSettings: boolean;
}

/** 定位整体不可用（缓冲区里连 API 都没有） */
export function geoUnsupported(): GeoGuidance {
  const caps = capabilities();
  if (caps.geo !== 'no') return { title: '', message: '', canOpenSettings: false };

  if (!window.isSecureContext) {
    return {
      title: '浏览器只在 HTTPS 下允许定位',
      message: '当前地址不是安全连接，定位接口会被浏览器静默拒绝。换成 https 地址打开，或让班委代签。',
      canOpenSettings: false,
    };
  }
  return {
    title: '这个环境不支持定位',
    message: '可以申请补签，或让班委代签。',
    canOpenSettings: false,
  };
}

/**
 * 用户拒绝了定位权限 —— 按宿主给不同的修法。
 *
 * @param canRetry 是否还有「重试」这条路（iOS 上拒绝一次后 require 再问，
 *                 浏览器不会再弹窗，只能去设置里改）
 */
export function geoDeniedGuidance(): GeoGuidance {
  const h = host();

  if (h.kind === 'android_shell') {
    return {
      title: '定位权限被关掉了',
      message: '到 系统设置 → 应用 → ClassPlus → 权限 → 位置信息，改成「允许」后回来重试。',
      canOpenSettings: true,
    };
  }

  /*
    鸿蒙的设置路径不一样（设置 → 应用和服务 → 应用管理 → 本应用 → 权限），
    复用 Android 的文案会让用户在系统设置里找不到入口。
  */
  if (h.kind === 'harmony_shell') {
    return {
      title: '定位权限被关掉了',
      message: '到 设置 → 应用和服务 → 应用管理 → ClassPlus → 权限 → 位置信息，改成「仅使用时允许」后回来重试。',
      canOpenSettings: true,
    };
  }

  if (h.ios) {
    return {
      title: '定位权限被关掉了',
      message: '到 设置 → 隐私与安全性 → 定位服务 → 找到浏览器，改成「使用 App 期间」。',
      canOpenSettings: false,
    };
  }

  if (h.kind === 'wechat') {
    return {
      title: '微信没有拿到定位权限',
      message: '点右上角「…」→「在浏览器打开」再试，或让班委代签。',
      canOpenSettings: false,
    };
  }

  return {
    title: '定位权限被关掉了',
    message: '点地址栏左侧的锁形图标，把「位置」改成允许后重试；也可以让班委代签。',
    canOpenSettings: false,
  };
}

/** 触发系统设置（仅壳内有效；返回 false 表示该走文案自行前往） */
export function openLocationSettings(): boolean {
  return openSettings('app');
}

/** 精度分级 —— 复用 `features/checkin/meta.ts` 的口径，这里只给阈值 */
export const ACCURACY_GOOD_M = 50;
export const ACCURACY_FAIR_M = 120;