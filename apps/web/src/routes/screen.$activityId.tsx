/**
 * `/screen/$activityId` —— 签到大屏（投影/教室屏幕）。
 *
 * 这条路由**挂在 rootRoute 下**，不进 `AppShell`：大屏要的是无导航壳的独立全屏，
 * 所以侧栏/顶栏/移动底栏都不会渲染。代价是 AppShell 的登录守卫也用不上了，
 * 这里自己补一个等价的守卫（loading → anonymous 跳 /login）。
 */

import { Navigate, useParams } from '@tanstack/react-router';
import { LiveScreen } from '@/features/screen/LiveScreen';
import { ScreenFallback } from '@/features/screen/ScreenFallback';
import { useAuth } from '@/lib/auth';

export function ScreenPage() {
  // 与其它页面一致：用 `strict: false` 取参数，避免和路由表的 from 写法耦合
  const params = useParams({ strict: false }) as { activityId?: string };
  const activityId = params.activityId ?? '';
  const { status } = useAuth();

  if (status === 'loading') {
    return <ScreenFallback tone="loading" title="正在载入大屏" message="正在校验登录状态…" />;
  }

  if (status === 'anonymous') {
    return <Navigate to="/login" replace />;
  }

  if (!activityId) {
    return (
      <ScreenFallback
        tone="error"
        title="缺少活动编号"
        message="地址里没有活动编号，无法确定要展示哪个活动的签到码。请从签到页的活动卡片重新进入。"
      />
    );
  }

  return <LiveScreen activityId={activityId} />;
}
