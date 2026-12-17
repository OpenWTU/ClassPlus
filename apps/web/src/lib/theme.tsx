import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { caps } from './capability';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const THEME_KEY = 'cp_theme';

interface ThemeValue {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  toggle: () => void;
}

const ThemeContext = createContext<ThemeValue | null>(null);

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function readMode(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    /* ignore */
  }
  return 'system';
}

function applyTheme(mode: ThemeMode): ResolvedTheme {
  const resolved: ResolvedTheme = mode === 'system' ? (systemPrefersDark() ? 'dark' : 'light') : mode;
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.style.colorScheme = resolved;
  syncShellColorScheme(resolved);
  return resolved;
}

/**
 * 把**页面实际生效的**主题告诉原生壳。
 *
 * ## 为什么必须同步
 *
 * 状态栏现在是透明的（`MainActivity.applySystemBars`），
 * 它显示的就是页面背景色。但状态栏**图标**的明暗由壳决定，
 * 而壳默认只能看系统设置 —— 两边一旦不一致就看不见图标：
 *
 *   · 系统亮色 + 用户手动选暗色页面 → 壳以为背景是亮的，画深色图标
 *     → 深灰图标压在 #090e1a 上，几乎不可见
 *   · 系统暗色 + 用户手动选亮色页面 → 壳画浅色图标 → 白图标压在 #f8fafc 上
 *
 * 而"跟随系统"只是三种模式之一，另外两种（强制亮/暗）必然出现上面的错配。
 *
 * 所以每次主题落地都要通知一次。桥不存在（浏览器/微信）时静默跳过。
 */
/**
 * 通知壳同步系统栏配色。
 *
 * ## 原来这里零校验（2026-12-09 安全审查 H2）
 *
 * 直接读 `window.ClassPlusNative` 就调 —— 没有 `isTrusted`、没有
 * `bridgeVersion`。而项目铁律是"`ClassPlusNative` 字面量只允许出现在
 * `lib/capability/` 里"。这属于纪律出口：任何页面（包括被导航进来的
 * 第三方页、跨域 iframe）都能改壳的状态栏配色，是 UI 欺骗面。
 *
 * 现在走 capability 层的统一判定，桥不可信时什么都不做。
 */
function syncShellColorScheme(resolved: ResolvedTheme): void {
  try {
    // caps.shell.setColorScheme 内部做 isTrusted + bridgeVersion 校验
    caps.shell.setColorScheme(resolved === 'dark');
  } catch {
    /* 桥坏了不影响页面主题 */
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => readMode());
  const [resolved, setResolved] = useState<ResolvedTheme>(() =>
    typeof document === 'undefined' ? 'light' : applyTheme(readMode()),
  );

  useEffect(() => {
    setResolved(applyTheme(mode));
  }, [mode]);

  // 跟随系统
  useEffect(() => {
    if (mode !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setResolved(applyTheme('system'));
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [mode]);

  const setMode = useCallback((next: ThemeMode) => {
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      /* ignore */
    }
    setModeState(next);
  }, []);

  const value = useMemo<ThemeValue>(
    () => ({
      mode,
      resolved,
      setMode,
      toggle: () => setMode(resolved === 'dark' ? 'light' : 'dark'),
    }),
    [mode, resolved, setMode],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme 必须在 <ThemeProvider> 内使用');
  return ctx;
}
