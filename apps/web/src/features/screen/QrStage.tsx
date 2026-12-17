/**
 * 大屏二维码舞台。
 *
 * 关键点（都是「投影上会出问题」的地方）：
 *  - **白底常驻**：白色卡片本身不参与换图，只有里面的 `<img>` 会换，所以不存在闪白/闪黑；
 *  - **双缓冲平滑换图**：新码先在内存里生成 dataURL，拿到后再叠一层淡入，
 *    旧码留在下面直到下一次换码 —— 换码瞬间屏幕上也始终有一张可扫的码；
 *  - **不重排**：尺寸固定 `min(60vh, 60vw)`，换图不会引起布局抖动；
 *  - **二维码内容只用 `payload`**：契约里 `payload` 就是 `<WEB_BASE_URL>/checkin?a=..&t=..`，
 *    后端没有给 SVG（`/qrcode` 才有），所以这里前端自己渲染，保证和二维码同源。
 */

import { toDataURL } from 'qrcode';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { CountdownRing } from './CountdownRing';

export interface QrStageProps {
  /** 二维码明文（契约 §4 的 `payload`） */
  payload: string;
  /** 当前码过期时间（ISO） */
  expiresAt: string;
  /** 码轮换周期（秒，契约默认 30） */
  windowSeconds: number;
  /** 活动非 open：二维码模糊（配合整屏遮罩） */
  dimmed: boolean;
  /** 轮询暂停（页面不可见） */
  paused: boolean;
  /** 首次加载中，用骨架占位 */
  loading: boolean;
}

interface QrLayer {
  key: string;
  src: string;
}

const QR_OPTIONS = {
  errorCorrectionLevel: 'M' as const,
  // 投影场景下模块少一点、格子大一点更好扫；白边由外层白卡片提供
  margin: 2,
  width: 1024,
  type: 'image/png' as const,
  color: { dark: '#0B1220', light: '#FFFFFF' },
};

export function QrStage({
  payload,
  expiresAt,
  windowSeconds,
  dimmed,
  paused,
  loading,
}: QrStageProps) {
  const [layers, setLayers] = useState<QrLayer[]>([]);
  const [genError, setGenError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  /* ---- 生成二维码：payload 变了才重新渲染，先解码完再换层 ---- */
  useEffect(() => {
    const text = payload.trim();
    if (!text) {
      setLayers([]);
      // 上一次生成失败的错误不能留在「等待签到码」上面
      setGenError(null);
      return;
    }
    let cancelled = false;
    setGenError(null);
    toDataURL(text, QR_OPTIONS)
      .then((src) => {
        if (cancelled) return;
        setLayers((prev) => {
          const current = prev[prev.length - 1];
          // 同一个 token 多次轮询会拿到同一张图，不触发重绘/动画
          if (current && current.src === src) return prev;
          // 最多保留两层：旧的在下面承接淡出，新的在上面淡入
          return current ? [current, { key: text, src }] : [{ key: text, src }];
        });
      })
      .catch(() => {
        if (!cancelled) setGenError('二维码生成失败');
      });
    return () => {
      cancelled = true;
    };
  }, [payload]);

  /* ---- 倒计时：250ms 一跳，环走得足够顺 ---- */
  useEffect(() => {
    if (paused) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [paused, expiresAt]);

  /* ---- 淡入结束后丢掉旧层：只留一张码在 DOM 里，避免旧码长期垫在下面 ---- */
  useEffect(() => {
    if (layers.length < 2) return;
    const timer = window.setTimeout(() => {
      setLayers((prev) => (prev.length > 1 ? [prev[prev.length - 1]] : prev));
    }, 700);
    return () => window.clearTimeout(timer);
  }, [layers]);

  const windowMs = windowSeconds * 1000;
  const expiresMs = expiresAt ? new Date(expiresAt).getTime() : 0;
  // 前端也要防御：后端万一给了个远未来的 expiresAt（历史数据/时钟错位），
  // 环里会显示几万秒这种荒谬数字。钳到窗口长度，最坏等于「刚换的新码」。
  const rawRemaining = expiresMs > 0 ? Math.max(0, expiresMs - now) : windowMs;
  const remainingMs = Math.min(rawRemaining, windowMs);
  const noPayload = payload.trim().length === 0;

  return (
    <div className="flex min-h-0 flex-col items-center justify-center gap-[3vh]">
      <div
        className="relative shrink-0"
        style={{
          width: 'min(60vh, 60vw)',
          height: 'min(60vh, 60vw)',
          minWidth: 200,
          minHeight: 200,
        }}
      >
        {/* 白色承托层：常驻，不参与换图 */}
        <div
          className="size-full rounded-[28px] bg-white p-[4.5%] shadow-[0_28px_80px_-24px_rgba(0,0,0,0.85)] transition-[filter,opacity] duration-500"
          style={dimmed ? { filter: 'blur(7px) brightness(0.82)', opacity: 0.75 } : undefined}
        >
          <div className="relative size-full">
            {layers.map((layer) => (
              <img
                key={layer.key}
                src={layer.src}
                alt="签到二维码"
                draggable={false}
                className="absolute inset-0 size-full object-contain"
                style={{ animation: 'cp-qr-fade-in 560ms cubic-bezier(0.22, 1, 0.36, 1) both' }}
              />
            ))}

            {layers.length === 0 && !genError && noPayload && !loading ? (
              <div className="flex size-full flex-col items-center justify-center gap-2 text-center">
                <span className="text-[15px] font-medium text-slate-700">等待签到码</span>
                <span className="text-[12px] text-slate-500">服务端还没有下发二维码，稍后会自动出现</span>
              </div>
            ) : null}

            {layers.length === 0 && !genError && (loading || !noPayload) ? (
              <div className="flex size-full items-center justify-center">
                <span
                  className={cn(
                    'size-10 rounded-full border-[3px] border-slate-200 border-t-sky-500',
                    loading ? 'animate-spin' : 'animate-spin opacity-70',
                  )}
                  aria-label="二维码生成中"
                />
              </div>
            ) : null}

            {genError ? (
              <div className="flex size-full flex-col items-center justify-center gap-2 text-center">
                <span className="text-[15px] font-medium text-slate-700">{genError}</span>
                <span className="text-[12px] text-slate-500">正在等待下一轮刷新</span>
              </div>
            ) : null}
          </div>
        </div>

        {/* 二维码四角描边：投影上更容易定位，也压住白卡的边缘 */}
        <div className="pointer-events-none absolute inset-0 rounded-[28px] ring-1 ring-white/15" />
      </div>

      <div className="flex items-center gap-5">
        <CountdownRing remainingMs={remainingMs} windowMs={windowMs} paused={paused} />
        <div className="text-left">
          <p className="text-[clamp(15px,1.5vw,22px)] font-medium text-white">
            每 {windowSeconds} 秒自动刷新
          </p>
          <p className="mt-1 text-[clamp(12px,1vw,15px)] text-white/45">
            {paused
              ? '页面不可见，刷新已暂停'
              : remainingMs > 0
                ? '手机扫码即可签到'
                : '正在换取新码…'}
          </p>
        </div>
      </div>
    </div>
  );
}
