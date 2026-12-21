/**
 * 签到大屏（投影/教室屏幕）—— 页面主体。
 *
 * 三件事决定了这个组件的写法：
 *  1. **它会被挂在投影上好几个小时**：所以轮询在标签页不可见时必须停（`refetchInterval: false`），
 *     所有会动的元素（时钟、倒计时环）在不可见时也停表，避免无意义的重绘。
 *  2. **它只有一块屏可用**：布局用 `h-dvh` 撑满、内部 `min-h-0` 收敛，右侧「最近签到」自己滚动，
 *     任何数据量都不会把二维码顶出屏幕。
 *  3. **它不能白屏也不该闪**：接口抖动时保留上一帧数据继续展示（只加一条小横幅），
 *     换码用双缓冲淡入（见 `QrStage`）。
 *
 * 页面挂在 rootRoute 下（**不在 AppShell 里**），所以登录守卫由本页自己完成。
 */

import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Expand, RefreshCw, RotateCcw, Unplug, Wifi } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { caps } from '@/lib/capability';
import { QrStage } from './QrStage';
import { RecentFeed } from './RecentFeed';
import { ScreenFallback, screenButtonClass } from './ScreenFallback';
import type { ScreenFallbackTone } from './ScreenFallback';
import { LiveStatsPanel } from './LiveStatsPanel';
import { screenApi } from './api';
import { screenKeys } from './keys';
import { formatClock, formatDateCn } from './format';
import { useFullscreen, useNow, usePageVisible } from './hooks';
import { normalizeLive } from './types';
import type { LivePhase } from './types';

/** 契约要求：10 秒一轮 */
const POLL_MS = 10_000;

/** 键盘帧动画：大屏上所有动效都集中在这里，不往全局 styles.css 里塞 */
const KEYFRAMES = `
@keyframes cp-qr-fade-in { from { opacity: 0 } to { opacity: 1 } }
@keyframes cp-live-row-in { from { opacity: 0; transform: translateY(-10px) scale(0.99) } to { opacity: 1; transform: none } }
@keyframes cp-live-blink { 0%, 100% { opacity: 1 } 50% { opacity: 0.25 } }
`;

export interface LiveScreenProps {
  activityId: string;
}

function describeError(error: unknown): { tone: ScreenFallbackTone; title: string; message: string; detail?: string } {
  if (error instanceof ApiError) {
    if (error.code === 'checkin_disabled') {
      return {
        tone: 'forbidden',
        title: '该活动没有开启签到',
        message: '大屏只对「已开启签到」的活动有效。请先在该活动里启用签到，再回来投屏。',
        detail: error.message,
      };
    }
    if (error.status === 401) {
      return {
        tone: 'forbidden',
        title: '登录状态已失效',
        message: '大屏需要登录后才能读取签到数据，请重新登录后再打开这个地址。',
        detail: error.message,
      };
    }
    if (error.status === 403) {
      return {
        tone: 'forbidden',
        title: '没有查看大屏的权限',
        message: '大屏接口只对班委及以上的同学开放。请用班委账号登录后重试，或换一台已登录的设备投屏。',
        detail: error.message,
      };
    }
    if (error.status === 404) {
      return {
        tone: 'error',
        title: '活动不存在',
        message: '这个活动可能已被删除，或者地址里的活动编号有误。请回到签到页重新进入。',
        detail: error.message,
      };
    }
    return {
      tone: 'error',
      title: '大屏数据读取失败',
      message: '服务端返回了异常，页面会继续自动重试，也可以点下面的按钮立即重试。',
      detail: `${error.status} · ${error.message}`,
    };
  }
  return {
    tone: 'error',
    title: '大屏数据读取失败',
    message: '网络似乎不通，页面会继续自动重试，恢复后二维码会自动回来。',
    detail: errorMessage(error),
  };
}

/** 活动非 open 时整屏遮罩的文案 */
function overlayFor(status: string, phase: LivePhase): { title: string; desc: string } | null {
  if (status === 'closed') return { title: '签到已结束', desc: '活动已关闭，二维码与口令通道均已停止。' };
  if (status === 'paused') return { title: '签到已暂停', desc: '活动被暂停，恢复后二维码会重新生效。' };
  if (status === 'cancelled') return { title: '活动已取消', desc: '该活动已取消，不再接受签到。' };
  if (status === 'archived') return { title: '活动已归档', desc: '归档活动不再接受签到。' };
  if (status === 'draft') return { title: '活动尚未开始', desc: '活动还是草稿，签到还没有开启。' };
  if (phase === 'ended') return { title: '签到已结束', desc: '签到窗口已关闭，扫码不再记录考勤。' };
  return null;
}

export function LiveScreen({ activityId }: LiveScreenProps) {
  useEffect(() => {
    caps.display.setBrightness(1);
    return () => {
      caps.display.setBrightness(-1);
    };
  }, []);
  const { status: authStatus } = useAuth();
  const visible = usePageVisible();
  const { isFullscreen, supported: fullscreenSupported, toggle: toggleFullscreen } = useFullscreen();
  const now = useNow(1000, visible);

  const liveQuery = useQuery({
    queryKey: screenKeys.live(activityId),
    queryFn: () => screenApi.live(activityId),
    enabled: Boolean(activityId) && authStatus === 'authenticated',
    staleTime: 0,
    gcTime: 60_000,
    // 省电核心：不可见就不轮询；可见时恢复 10s 一次
    refetchInterval: visible ? POLL_MS : false,
    refetchIntervalInBackground: false,
    retry: (failureCount, error) => {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
      return failureCount < 2;
    },
  });

  const view = useMemo(() => normalizeLive(liveQuery.data, activityId), [liveQuery.data, activityId]);

  // 从后台切回来时立刻补一次，不等下一个 10s（投影前的人正在等人进场，差 10 秒很明显）
  const { refetch } = liveQuery;
  const wasVisible = useRef(visible);
  useEffect(() => {
    // 只在「不可见 → 可见」时补拉；首挂载由 useQuery 自己发第一次请求，
    // 这里再 refetch 会取消/重复刚发出的请求。
    if (visible && !wasVisible.current) void refetch();
    wasVisible.current = visible;
  }, [visible, refetch]);

  // 投影时浏览器标签页标题也应该是活动名，方便多标签辨认
  useEffect(() => {
    if (!view) return;
    const previous = document.title;
    document.title = `${view.activity.title} · 签到大屏`;
    return () => {
      document.title = previous;
    };
  }, [view]);

  const lastUpdated = liveQuery.dataUpdatedAt > 0 ? formatClock(liveQuery.dataUpdatedAt) : null;

  /* ---- 首次加载 / 首次失败：整屏兜底，绝不白屏 ---- */
  if (!view) {
    if (liveQuery.isError) {
      const info = describeError(liveQuery.error);
      return (
        <>
          <style dangerouslySetInnerHTML={{ __html: KEYFRAMES }} />
          <ScreenFallback
            tone={info.tone}
            title={info.title}
            message={info.message}
            detail={info.detail}
            actions={
              <>
                <button type="button" className={screenButtonClass('solid')} onClick={() => void refetch()}>
                  <RefreshCw className="size-4" aria-hidden />
                  重试
                </button>
                <Link to="/checkin/$activityId" params={{ activityId }} className={screenButtonClass()}>
                  返回签到页
                </Link>
              </>
            }
          />
        </>
      );
    }
    return (
      <>
        <style dangerouslySetInnerHTML={{ __html: KEYFRAMES }} />
        <ScreenFallback
          tone="loading"
          title="正在连接签到大屏"
          message="正在读取当前二维码与到场人数，通常一秒内完成。"
        />
      </>
    );
  }

  const { activity, phase, stats, checkout, windowSeconds, expiresAt, payload, recent } = view;
  const overlay = overlayFor(activity.status, phase);
  const dimmed = Boolean(overlay);

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: KEYFRAMES }} />
      <div
        className="relative flex min-h-dvh w-full flex-col overflow-hidden text-white md:h-dvh"
        style={{
          backgroundColor: '#0B1220',
          backgroundImage:
            'radial-gradient(circle at 18% 0%, rgba(56,189,248,0.10), transparent 55%), radial-gradient(circle at 88% 92%, rgba(52,211,153,0.07), transparent 52%)',
        }}
      >
        {/* 主体：左 60% 二维码 / 右 40% 数据 */}
        <main className="grid min-h-0 flex-1 grid-cols-1 gap-[2vw] px-[3vw] py-[2.4vh] md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] [&>*]:min-w-0">
          <section className="flex min-h-0 items-center justify-center">
            <QrStage
              payload={payload}
              expiresAt={expiresAt}
              windowSeconds={windowSeconds}
              dimmed={dimmed}
              paused={!visible}
              loading={liveQuery.isFetching}
            />
          </section>

          <section className="flex min-h-0 flex-col gap-[1.6vh] overflow-hidden">
            <LiveStatsPanel
              title={activity.title}
              startAt={activity.startAt}
              endAt={activity.endAt}
              phase={phase}
              stats={stats}
              checkout={checkout}
            />
            <RecentFeed items={recent} loading={liveQuery.isFetching} />
          </section>
        </main>

        {/* 底部：时钟 + 全屏提示 + 同步状态 */}
        <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-white/[0.08] px-[3vw] py-[1.5vh]">
          <div className="flex items-baseline gap-3">
            <span
              className="font-semibold leading-none tabular-nums text-white"
              style={{ fontSize: 'clamp(20px, 2vw, 32px)' }}
            >
              {formatClock(now)}
            </span>
            <span className="text-[clamp(11px,0.95vw,14px)] text-white/40">{formatDateCn(now)}</span>
          </div>

          <div className="flex items-center gap-3 text-[clamp(11px,0.9vw,13px)] text-white/45">
            {!visible ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 px-2.5 py-1 text-amber-300">
                <Unplug className="size-3.5" aria-hidden />
                页面不可见，刷新已暂停
              </span>
            ) : liveQuery.isError ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-400/15 px-2.5 py-1 text-rose-300">
                <Unplug className="size-3.5" aria-hidden />
                连接异常，正在重试
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <Wifi className="size-3.5" aria-hidden />
                每 10 秒同步{lastUpdated ? ` · 更新于 ${lastUpdated}` : ''}
              </span>
            )}

            {fullscreenSupported ? (
              <>
                <span className="hidden items-center gap-1.5 md:inline-flex">
                  按
                  <kbd className="rounded-[6px] border border-white/20 bg-white/[0.08] px-1.5 py-0.5 font-mono text-[11px] text-white/70">
                    F
                  </kbd>
                  全屏 · Esc 退出
                </span>
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className={screenButtonClass()}
                  title={isFullscreen ? '退出全屏（Esc）' : '进入全屏（F）'}
                >
                  <Expand className="size-4" aria-hidden />
                  {isFullscreen ? '退出全屏' : '全屏'}
                </button>
              </>
            ) : (
              <span className="text-white/30">当前浏览器不支持全屏</span>
            )}
          </div>
        </footer>

        {/* 活动非 open：整屏遮罩（二维码同时被模糊，见 QrStage 的 dimmed） */}
        {overlay ? (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-5 bg-[#0B1220]/80 px-6 text-center backdrop-blur-[3px]">
            <p
              className="font-semibold leading-none tracking-tight text-white"
              style={{ fontSize: 'clamp(34px, 5.4vw, 84px)' }}
            >
              {overlay.title}
            </p>
            <p className="max-w-[46ch] text-[clamp(13px,1.2vw,18px)] leading-relaxed text-white/60">
              {overlay.desc}
            </p>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-3">
              <Link to="/checkin/$activityId" params={{ activityId }} className={screenButtonClass('solid')}>
                <RotateCcw className="size-4" aria-hidden />
                返回签到页
              </Link>
              <button type="button" onClick={() => void refetch()} className={screenButtonClass()}>
                <RefreshCw className="size-4" aria-hidden />
                刷新状态
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}
