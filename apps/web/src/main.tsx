import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { OfflineBanner } from '@/components/OfflineBanner';
import { ScanFeedbackOverlay } from '@/features/checkin/ScanFeedbackOverlay';
import { ToastProvider } from '@/components/ui';
import { AuthProvider } from '@/lib/auth';
import { initCapabilityLayer } from '@/lib/capability';
import { initNetworkStatus } from '@/lib/net/status';
import { initPwa } from '@/lib/pwa/register';
import { queryClient } from '@/lib/query';
import { ThemeProvider } from '@/lib/theme';
import { router } from './router';
import './styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('#root 节点缺失，请检查 index.html');

/**
 * 启动顺序有讲究，别调换：
 *
 * 1. `initCapabilityLayer()` —— 必须在**渲染之前**。
 *    它接管 `window.__cpNative`（壳的单一回调对象 → 多监听器分发器）、
 *    装 `__cpBack` 协议、把安全区写进 CSS 变量。
 *    晚一步就会丢壳在首帧前发来的事件，而且首帧布局会用到 0 安全区。
 *
 * 2. `initNetworkStatus()` —— 渲染前绑好 online/offline 事件，
 *    否则首帧的 `isOffline()` 读到的是未初始化的值。
 *
 * 3. `initPwa()` —— 渲染**之后**。它要注册 Service Worker、开始版本轮询，
 *    这些都不该抢首屏带宽（内部还会等 `load` 事件）。
 */
initCapabilityLayer();
initNetworkStatus();

// AuthProvider 内部会用到 useQueryClient，顺序必须保持 Theme → Query → Toast → Auth
createRoot(container).render(
  <StrictMode>
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <AuthProvider>
            {/*
              离线提示条挂在 Router 之外：不属于任何一个路由，出现时也不该引起路由重渲染。
              层级 z-50 高于侧栏/底栏（z-40），低于弹窗遮罩（z-60+）。
              Web 有新版本时不再显示"有新版本，刷新即可"横幅，由 lib/pwa/register.ts
              检测到 version.json / SW 更新后静默自动刷新。
            */}
            <OfflineBanner />
            <ScanFeedbackOverlay />
            <RouterProvider router={router} />
          </AuthProvider>
        </ToastProvider>
      </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
);

// PWA 放在 render 之后：它内部会等 `load` 事件再真正开始干活
initPwa();
