/**
 * 轻量离线只读缓存（localStorage，零额外依赖）。
 *
 * 用于课表与待办等高频只读视图：在线请求成功后静默落盘一份快照，
 * 断网或后端暂不可用时自动回退展示最近一次缓存，并附带清晰的「缓存于 X 前」提示。
 */

const PREFIX = 'cp_offline_v1:';
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface OfflineCacheEnvelope<T> {
  savedAt: number;
  data: T;
}

export function saveOfflineCache<T>(key: string, data: T): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const envelope: OfflineCacheEnvelope<T> = {
      savedAt: Date.now(),
      data,
    };
    window.localStorage.setItem(`${PREFIX}${key}`, JSON.stringify(envelope));
  } catch {
    /* 隐私模式或配额满时静默忽略，不阻塞主流程 */
  }
}

export function loadOfflineCache<T>(
  key: string,
  maxAgeMs: number = DEFAULT_MAX_AGE_MS,
): OfflineCacheEnvelope<T> | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(`${PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineCacheEnvelope<T>>;
    if (typeof parsed.savedAt !== 'number' || parsed.data === undefined) return null;
    if (Date.now() - parsed.savedAt > maxAgeMs) return null;
    return { savedAt: parsed.savedAt, data: parsed.data };
  } catch {
    return null;
  }
}

export function formatCacheAge(savedAt: number, now: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - savedAt) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}
