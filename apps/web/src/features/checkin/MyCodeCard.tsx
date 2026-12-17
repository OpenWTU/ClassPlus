import { useQuery } from '@tanstack/react-query';
import { CircleAlert, Copy, QrCode, RefreshCw, ScanLine } from 'lucide-react';
import { toDataURL } from 'qrcode';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { copyText } from './meta';
import { reverseCodeApi, reverseCodeKeys } from './reverseCode';

/**
 * 「我的签到码」——学生出示、班委扫。
 *
 * 三个必须做对的点：
 *  1. **30 秒轮换**：`refetchInterval` 跟服务端的 `windowSeconds` 对齐，标签页不可见时
 *     暂停轮询（`refetchIntervalInBackground: false`），回到前台立刻补拉一次，
 *     否则回到页面会看到一张已经失效的码。
 *  2. **换图不闪白**：白色承托层常驻，只有里面的 `<img>` 换；新码先在内存里
 *     `toDataURL` 生成好再叠一层淡入，旧的留在下面直到淡入结束（双缓冲）。
 *  3. **不能让学生以为自己扫**：文案写死「由班委扫码为你代签到」，
 *     并给出「复制文本给班委手输」的兜底入口（对应班委页的手动粘贴）。
 */

const QR_OPTIONS = {
  errorCorrectionLevel: 'M' as const,
  // 手机屏幕扫码：模块别太密，留 2 格白边给扫码器定位
  margin: 2,
  width: 720,
  type: 'image/png' as const,
  color: { dark: '#0B1220', light: '#FFFFFF' },
};

interface QrLayer {
  key: string;
  src: string;
}

/** 换码倒计时环（纯 SVG，不动画库；颜色走设计 token） */
function RotateRing({ remainingMs, windowMs }: { remainingMs: number; windowMs: number }) {
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const ratio = Math.max(0, Math.min(1, remainingMs / Math.max(1, windowMs)));
  return (
    <svg viewBox="0 0 24 24" className="size-4 -rotate-90" aria-hidden>
      <circle
        cx="12"
        cy="12"
        r={radius}
        fill="none"
        strokeWidth={3}
        style={{ stroke: 'var(--cp-border)' }}
      />
      <circle
        cx="12"
        cy="12"
        r={radius}
        fill="none"
        strokeWidth={3}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - ratio)}
        style={{ stroke: 'var(--cp-brand)', transition: 'stroke-dashoffset 240ms linear' }}
      />
    </svg>
  );
}

export function MyCodeCard() {
  const toast = useToast();
  const [now, setNow] = useState(() => Date.now());
  const [layers, setLayers] = useState<QrLayer[]>([]);
  const [genError, setGenError] = useState<string | null>(null);

  const codeQuery = useQuery({
    queryKey: reverseCodeKeys.myCode,
    queryFn: () => reverseCodeApi.myCode(),
    // token 是限时的：每次都当新数据，缓存只会让人拿到过期的码
    staleTime: 0,
    gcTime: 0,
    retry: 0,
    refetchOnMount: 'always',
    // 与后端 PERSONAL_CODE_WINDOW_SECONDS 对齐；后台标签页不轮询
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });

  const token = codeQuery.data?.token ?? '';
  const windowSeconds = codeQuery.data?.windowSeconds ?? 30;
  const windowMs = windowSeconds * 1000;

  // 回到前台补一次：默认全局关掉了 refetchOnWindowFocus，这里按需自己拉
  const dataUpdatedAtRef = useRef(0);
  dataUpdatedAtRef.current = codeQuery.dataUpdatedAt;
  const refetchRef = useRef(codeQuery.refetch);
  refetchRef.current = codeQuery.refetch;

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      // 刚拉过就别再打（避免「解锁屏幕」之类的高频切换打爆接口）
      if (Date.now() - dataUpdatedAtRef.current < 5_000) return;
      void refetchRef.current();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  /* ---- 生成二维码：token 变了才重绘，先出图再换层 ---- */
  useEffect(() => {
    const text = token.trim();
    if (!text) {
      setLayers([]);
      return;
    }
    let cancelled = false;
    setGenError(null);
    toDataURL(text, QR_OPTIONS)
      .then((src) => {
        if (cancelled) return;
        setLayers((prev) => {
          const current = prev[prev.length - 1];
          if (current && current.src === src) return prev;
          // 最多两层：旧的在下面承接淡出，新的在上面淡入
          return current ? [current, { key: text, src }] : [{ key: text, src }];
        });
      })
      .catch(() => {
        if (!cancelled) setGenError('二维码生成失败，请点刷新重试');
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  /* ---- 淡入结束后丢掉旧层：DOM 里始终只有一张码 ---- */
  useEffect(() => {
    if (layers.length < 2) return;
    const timer = window.setTimeout(() => {
      setLayers((prev) => (prev.length > 1 ? [prev[prev.length - 1]] : prev));
    }, 700);
    return () => window.clearTimeout(timer);
  }, [layers]);

  /* ---- 每秒走一格：换码倒计时 ---- */
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  /** 下一次换码时刻：以「最近一次成功取到码」为锚点，和轮询节奏一致 */
  const rotateAt = useMemo(
    () => (codeQuery.dataUpdatedAt ? codeQuery.dataUpdatedAt + windowMs : 0),
    [codeQuery.dataUpdatedAt, windowMs],
  );
  const rotateRemainingMs = rotateAt ? Math.max(0, rotateAt - now) : windowMs;
  /** 正在换码：旧码继续显示（不闪白），只用文案说明 */
  const rotating = codeQuery.isFetching && Boolean(codeQuery.data);

  const handleCopy = useCallback(async () => {
    if (!token) return;
    const ok = await copyText(token);
    if (ok) toast.success('码文本已复制', '把这个给班委手动粘贴也可以代签');
    else toast.error('复制失败，请让班委直接扫码');
  }, [token, toast]);

  return (
    <Card aria-labelledby="my-code-title">
      <CardHeader>
        <CardTitle id="my-code-title" className="flex items-center gap-1.5">
          <QrCode className="size-4 text-fg-subtle" aria-hidden />
          我的签到码
        </CardTitle>
        <Badge tone="brand" dot>
          班委扫码
        </Badge>
      </CardHeader>

      {codeQuery.isError ? (
        <div className="flex flex-col items-center gap-2 rounded-card border border-danger/40 bg-danger-soft px-3 py-8 text-center">
          <CircleAlert className="size-5 text-danger" aria-hidden />
          <p className="text-[13px] font-medium text-fg">签到码获取失败</p>
          <p className="text-[12px] text-fg-muted">{errorMessage(codeQuery.error)}</p>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="size-3.5" />}
            onClick={() => void codeQuery.refetch()}
          >
            重试
          </Button>
        </div>
      ) : codeQuery.isLoading || !codeQuery.data ? (
        <div className="space-y-2">
          <Skeleton className="mx-auto h-10 w-40" />
          <Skeleton className="mx-auto aspect-square w-full max-w-[240px] rounded-card" />
          <Skeleton className="mx-auto h-4 w-28" />
        </div>
      ) : (
        <div className="flex flex-col items-center">
          {/* 大字姓名/学号：班委扫之前先核对是谁 */}
          <p className="text-[20px] font-semibold leading-tight text-fg">{codeQuery.data.name}</p>
          <p className="mt-0.5 font-mono text-[13px] text-fg-subtle">{codeQuery.data.sno}</p>

          <div className="relative mt-3 w-full max-w-[240px]">
            {/* 白色承托层常驻：暗色模式下二维码也必须在白底上 */}
            <div className="rounded-card bg-white p-3 shadow-card">
              <div className="relative aspect-square w-full">
                {layers.map((layer) => (
                  <img
                    key={layer.key}
                    src={layer.src}
                    alt="我的签到码"
                    draggable={false}
                    className="absolute inset-0 size-full object-contain"
                    style={{ animation: 'cp-fade-in 320ms ease-out both' }}
                  />
                ))}

                {layers.length === 0 && !genError ? (
                  <div className="flex size-full items-center justify-center">
                    <span className="size-8 animate-cp-spin rounded-full border-[3px] border-slate-200 border-t-sky-500" />
                  </div>
                ) : null}

                {genError ? (
                  <div className="flex size-full flex-col items-center justify-center gap-1 px-2 text-center">
                    <span className="text-[13px] font-medium text-slate-700">{genError}</span>
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2 text-[12px] text-fg-muted">
            <Badge tone={rotating || rotateRemainingMs <= 0 ? 'neutral' : 'success'}>
              {rotating || rotateRemainingMs <= 0 ? (
                '正在刷新…'
              ) : (
                <>
                  <RotateRing remainingMs={rotateRemainingMs} windowMs={windowMs} />
                  {`${Math.ceil(rotateRemainingMs / 1000)} 秒后刷新`}
                </>
              )}
            </Badge>
            {/*
              这里原来还有一句「有效 30 秒」—— 和左边的倒计时徽标、
              以及下方「码每 30 秒自动换新」是同一件事的第三遍。
              倒计时本身就是有效期，删掉。
            */}
          </div>

          <p className="mt-3 max-w-[280px] text-center text-[12px] leading-relaxed text-fg-muted">
            此码由 <strong className="font-semibold text-fg">班委扫码</strong>{' '}
            为你代签到，请出示给班委。
          </p>
          <p className="mt-1 max-w-[280px] text-center text-[11px] leading-relaxed text-fg-subtle">
            自己扫自己的码无效；截图发出去也会很快失效。
          </p>

          <Button
            variant="ghost"
            size="sm"
            className="mt-1 min-h-[44px] text-[12px]"
            leftIcon={<Copy className="size-3.5" />}
            onClick={() => void handleCopy()}
          >
            复制码文本给班委手输
          </Button>
        </div>
      )}

      <p className="mt-1 flex items-start gap-1.5 rounded-[8px] bg-surface-2 px-2.5 py-2 text-[11px] leading-relaxed text-fg-subtle">
        <ScanLine className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>班委打开「扫学生码」页面，连续扫一圈即可为全班代签到，不用你自己操作。</span>
      </p>
    </Card>
  );
}
