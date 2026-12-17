/**
 * 大屏专用 hooks —— 全部与「长时间挂在投影上」这个场景有关。
 *
 * 1. `usePageVisible`：标签页不可见时暂停轮询（投影常挂着，切走就不该继续打接口）
 * 2. `useFullscreen`：F 键 / 按钮切全屏，Esc 由浏览器原生退出，这里只同步状态
 * 3. `useNow`：只给「时钟 / 倒计时」用的秒级（或自定义间隔）心跳
 */

import { useCallback, useEffect, useRef, useState } from 'react';

/** 页面是否可见（`document.visibilitychange`） */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : !document.hidden,
  );

  useEffect(() => {
    const sync = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', sync);
    // 部分浏览器从「最小化」恢复时不抛 visibilitychange，用 focus 再兜一次
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
    };
  }, []);

  return visible;
}

export interface FullscreenValue {
  isFullscreen: boolean;
  supported: boolean;
  toggle: () => void;
  enter: () => void;
}

function readFullscreen(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.fullscreenElement);
}

/**
 * 全屏控制。
 * - `F` 键在非输入态下切换；`Ctrl/Cmd/Alt + F` 不拦截（留给浏览器/系统）
 * - `Esc` 不在这里处理：全屏态下按 Esc 是浏览器行为，`fullscreenchange` 会把状态同步回来
 * - 失败（未获得用户手势、被策略拒绝）静默吞掉，不打断大屏展示
 */
export function useFullscreen(): FullscreenValue {
  const [isFullscreen, setIsFullscreen] = useState(readFullscreen);
  const supported =
    typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);

  useEffect(() => {
    const sync = () => setIsFullscreen(readFullscreen());
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  const enter = useCallback(() => {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen().catch(() => {
        /* 用户手势缺失或被策略拒绝：保持当前状态 */
      });
    }
  }, []);

  const toggle = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    enter();
  }, [enter]);

  // F 键监听：输入框内不劫持，避免以后在页面上加搜索框时互相打架
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'f' && event.key !== 'F') return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      event.preventDefault();
      toggleRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return { isFullscreen, supported, toggle, enter };
}

/** 周期心跳：返回当前时间戳，`active=false` 时停表（省电） */
export function useNow(intervalMs = 1000, active = true): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs, active]);

  return now;
}
