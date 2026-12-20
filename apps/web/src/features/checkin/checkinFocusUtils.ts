import type { GeoFailure } from './geo';

/** 页面的全部形态（设计规格里的 15 个态合并了 closed / error 的对外表现） */
export type FocusPhase =
  | 'resolving'
  | 'idle'
  | 'waiting'
  | 'needs-permission'
  | 'locating'
  | 'signing'
  | 'done'
  | 'done-out'
  | 'needs-qr'
  | 'manual'
  | 'outside-fence'
  | 'on-leave'
  | 'nothing'
  | 'closed'
  | 'error';

export interface FocusNotice {
  kind: 'error' | 'closed';
  title: string;
  message: string;
}

/** 定位失败 → 一句人话（拒绝/非 HTTPS 的文案按设计规格改写，其余复用 `geoFailure`） */
export function noticeOfGeo(failure: GeoFailure): FocusNotice {
  if (failure.kind === 'denied') {
    return {
      kind: 'error',
      title: '定位权限被关掉了',
      message: '点地址栏左侧的锁形图标，把「位置」改成允许后重试；也可以让班委代签。',
    };
  }
  if (failure.kind === 'insecure') {
    return {
      kind: 'error',
      title: '浏览器只在 HTTPS 下允许定位',
      message: '当前地址不是安全连接，定位接口会被浏览器静默拒绝。换成 https 地址打开，或让班委代签。',
    };
  }
  return { kind: 'error', title: failure.title, message: failure.message };
}

export const asNumber = (value: unknown, fallback: number | null): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
