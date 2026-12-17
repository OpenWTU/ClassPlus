import { useEffect, useState } from 'react';

/**
 * 极小的响应式断点 hook（基座没有提供，写在 feature 内不污染 lib/）。
 * 移动端优先：`<768` 用卡片列表替代表格，按钮触控区域保证 ≥44px。
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia(query).matches,
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    setMatches(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

/** Tailwind 的 `md` 断点是 768px，小于它就换成卡片布局 */
export function useIsMobile(): boolean {
  return useMediaQuery('(max-width: 767px)');
}
