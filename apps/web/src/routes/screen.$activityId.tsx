import { Navigate, useParams } from '@tanstack/react-router';
import { useEffect } from 'react';
import { LiveScreen } from '@/features/screen/LiveScreen';
import { ScreenFallback } from '@/features/screen/ScreenFallback';
import { useAuth } from '@/lib/auth';

/**
 * `/screen/$activityId` —— 签到大屏（投影/教室独立全屏模式）。
 */
export function ScreenPage() {
  const params = useParams({ strict: false }) as { activityId?: string };
  const activityId = params.activityId ?? '';
  const { status } = useAuth();

  useEffect(() => {
    const prev = document.title;
    document.title = '签到大屏 · ClassPlus';
    return () => {
      document.title = prev;
    };
  }, []);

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
