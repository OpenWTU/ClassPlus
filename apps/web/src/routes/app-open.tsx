/**
 * `/app/*` —— 深链的**网页兜底页**，同时主动唤起 App。
 *
 * ## 为什么不是简单的 redirect
 *
 * Android 的 App Links 依赖 `assetlinks.json` 自动校验，而校验是**异步**的：
 * 装完包要联网去 `/.well-known/assetlinks.json` 比对证书指纹。
 * 校验成功之前，`https://…/app/xxx` 会老老实实落到网页上 ——
 * 用户看到的却是「明明装了 App 却没跳」，非常像 bug。
 *
 * 所以这里不等系统：只要宿主是 Android 浏览器，就**立刻用 `intent://` 唤起**。
 * `classplus://` 这条通道不需要任何校验，装了 App 就一定生效。
 *
 * 真正跳走时本页会被切到后台；1.2 秒内没跳走，就认为是没装 App，
 * 直接进对应网页 —— 不让用户卡在一个空白的"正在打开"页。
 */

import { useEffect, useState } from 'react';
import { host } from '@/lib/capability/host';
import { intentLink } from '@/lib/deeplink';

export function AppOpenPage() {
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    // 深链里的查询串要原样带过去（例如 /app/checkin?activityId=123）
    const { pathname, search, hash } = window.location;
    const inner = `${pathname.replace(/^\/app/, '') || '/'}${search}${hash}`;
    const kind = host().kind;

    /*
      非 Android 浏览器（iOS / 桌面 / 壳内）没有可唤起的对象，
      直接进网页，连"正在打开"都不该闪一下。
    */
    if (kind !== 'android_browser') {
      window.location.replace(inner);
      return;
    }

    window.location.href = intentLink(inner);

    const timer = window.setTimeout(() => {
      /*
        还在前台 = 没跳走。两种可能：没装 App，或用户取消了系统弹窗。
        两种都进网页 —— 网页版功能完整，不该把人堵在这里。
      */
      setGaveUp(true);
      window.location.replace(inner);
    }, 1200);

    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="text-[15px] font-medium text-fg">{gaveUp ? '正在打开网页版…' : '正在打开 App…'}</p>
      <p className="text-[12px] text-fg-subtle">如果没有反应，说明还没安装 ClassPlus</p>
    </div>
  );
}
