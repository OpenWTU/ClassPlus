/**
 * 扫码取景组件。
 *
 * 解码只使用 WeChatQRCode（自编译 OpenCV 5.1.0 + wechat_qrcode WASM）；
 * 相机权限、设备选择、预览、手电、缩放、页面可见性复用开源库
 * `qr-camera-scanner`，不再自己维护 getUserMedia / 设备枚举 / 手电 / 双指缩放。
 *
 * Android 新壳（BRIDGE_VERSION >= 3）检测到原生扫码能力时自动切换为
 * `jenly1314/WeChatQRCode:wechat-qrcode-scanning` 原生整套扫码；旧壳/浏览器
 * 继续使用 Web WeChat WASM；只有 WeChat WASM 初始化失败时才动态降级
 * qr-camera-scanner 内置的 zxing-wasm 兜底。
 */
import QrCameraScanner, { cameraErrorKind } from 'qr-camera-scanner';
import { CameraOff, LoaderCircle, Zap, ZapOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { caps } from '@/lib/capability';
import { parseQrPayload } from './qr';

/** 摄像头失败的归一化类型：界面据 kind 给不同的降级话术 */
export interface CameraFailure {
  kind: 'unsupported' | 'denied' | 'notfound' | 'busy' | 'unknown';
  message: string;
}

/** 把 qr-camera-scanner / 浏览器相机错误翻成人话 */
export function mapCameraError(error: unknown): CameraFailure {
  const kind = cameraErrorKind(error);
  switch (kind) {
    case 'permission':
      return {
        kind: 'denied',
        message: '摄像头权限被拒绝。请在地址栏的权限设置里允许摄像头后重试，或改用手动输入。',
      };
    case 'no-camera':
      return { kind: 'notfound', message: '没有检测到可用的摄像头，请改用手动输入。' };
    case 'in-use':
      return { kind: 'busy', message: '摄像头被其它应用占用，关闭后重试，或改用手动输入。' };
    case 'unsupported':
      return { kind: 'unsupported', message: '当前浏览器不支持摄像头扫码，请改用手动输入。' };
    case 'insecure':
      return { kind: 'unsupported', message: '摄像头需要 HTTPS 安全页面才能使用，请改用手动输入。' };
    default: {
      const text = error instanceof Error ? error.message : '';
      return {
        kind: 'unknown',
        message: text ? `摄像头启动失败：${text}` : '摄像头启动失败，请改用手动输入。',
      };
    }
  }
}

export interface CameraScannerProps {
  /** 为 false 时立即释放摄像头（关闭弹窗/已识别到结果） */
  active: boolean;
  /** 识别到二维码内容（同一帧可能多次回调，由父组件去重） */
  onDetect: (text: string) => void;
  /** 启动失败（权限/无设备/不支持） */
  onFailure: (failure: CameraFailure) => void;
  /** 紧凑模式：相机已经失败时把取景框压扁，避免把输入框挤出屏幕 */
  compact?: boolean;
}

type WebEngine = 'wechat' | 'zxing';

function newReqId(): string {
  return `qr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function CameraScanner({ active, onDetect, onFailure, compact = false }: CameraScannerProps) {
  const onDetectRef = useRef(onDetect);
  onDetectRef.current = onDetect;
  const onFailureRef = useRef(onFailure);
  onFailureRef.current = onFailure;

  const nativeSupported = caps.qr.supported;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scannerRef = useRef<QrCameraScanner | null>(null);
  const [engine, setEngine] = useState<WebEngine>('wechat');
  const [starting, setStarting] = useState(false);
  const [ready, setReady] = useState(false);
  const [canTorch, setCanTorch] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [zoomRange, setZoomRange] = useState<[number, number] | null>(null);
  const [zoom, setZoom] = useState(1);
  /** 原生扫码取消/结束但还没拿到有效码时，阻止 effect 立刻重复拉起原生页 */
  const [nativeClosed, setNativeClosed] = useState(false);
  const [nativeSession, setNativeSession] = useState(0);

  /* ------------------------------------------------------------------ 原生扫码 */
  useEffect(() => {
    if (!active || !nativeSupported) return;
    if (nativeClosed) return;
    const reqId = newReqId();
    let cancelled = false;
    let gotResult = false;
    const off = caps.qr.onResult((event) => {
      if (cancelled || event.reqId !== reqId) return;
      if (event.type === 'result') {
        const texts = event.results;
        // 同帧可能同时出现多张学生码：只优先发送有效签到码（全部），
        // 无效码仅在整帧都没有有效码时抛给业务层做一次提示。
        const valid = texts.filter((t) => parseQrPayload(t).token);
        const picked = valid.length > 0 ? valid : texts.slice(0, 1);
        if (picked.length > 0) {
          gotResult = true;
          for (const text of picked) onDetectRef.current(text);
        }
      } else if (event.type === 'closed') {
        setNativeClosed(!gotResult);
      } else if (event.type === 'error') {
        setNativeClosed(true);
        onFailureRef.current({
          kind: 'unknown',
          message: event.message || '原生扫码启动失败，请重试或改用手动输入。',
        });
      }
    });
    const started = caps.qr.start(reqId);
    if (!started) {
      off();
      setNativeClosed(true);
      onFailureRef.current({ kind: 'unknown', message: '原生扫码启动失败，请改用手动输入。' });
      return;
    }
    return () => {
      cancelled = true;
      off();
      caps.qr.stop(reqId);
    };
  }, [active, nativeSupported, nativeClosed, nativeSession]);

  // 重新激活时允许再次拉起原生扫码
  useEffect(() => {
    if (active) return;
    setNativeClosed(false);
  }, [active]);

  /* ------------------------------------------------------------------ Web 扫码 */
  useEffect(() => {
    if (!active || nativeSupported) return;
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    let scanner: QrCameraScanner | null = null;
    setStarting(true);
    setReady(false);
    setTorchOn(false);
    setCanTorch(false);
    setZoomRange(null);

    void (async () => {
      try {
        const options =
          engine === 'wechat'
            ? {
                workerFactory: () =>
                  new Worker(new URL('../wechat-qr/wechatQr.worker.ts', import.meta.url), {
                    type: 'module',
                  }),
                formats: ['qr_code' as const],
                width: 1920,
                height: 1080,
                maxScansPerSecond: 8,
                repeatQuietMs: 0,
                preferNative: false,
                collectStats: false,
              }
            : {
                // 兜底：qr-camera-scanner 自带 zxing-wasm worker（不使用 BarcodeDetector）
                formats: ['qr_code' as const],
                width: 1920,
                height: 1080,
                maxScansPerSecond: 8,
                repeatQuietMs: 0,
                preferNative: false,
              };
        scanner = new QrCameraScanner(
          video,
          (result) => {
            if (!cancelled && result?.data) onDetectRef.current(result.data);
          },
          {
            ...options,
            onError: (error) => {
              if (cancelled) return;
              const kind = cameraErrorKind(error);
              // 只有「引擎/解码器未知错误」才降级 zxing；相机权限/占用等直接上报
              if (engine === 'wechat' && kind === 'unknown') {
                setEngine('zxing');
              } else {
                onFailureRef.current(mapCameraError(error));
              }
            },
          },
        );
        scannerRef.current = scanner;
        await scanner.start();
        if (cancelled) return;
        setStarting(false);
        setReady(true);
        setCanTorch(scanner.hasTorch());
        const range = scanner.zoomRange();
        if (range) {
          setZoomRange([range.min, range.max]);
          setZoom(Number(scanner.track?.getSettings().zoom ?? range.min));
        }
        scanner
          .decoderReady()
          .then(() => {
            if (cancelled) return;
          })
          .catch(() => {
            if (cancelled) return;
            if (engine === 'wechat') setEngine('zxing');
            else onFailureRef.current({ kind: 'unsupported', message: '扫码引擎加载失败，请检查网络后重试。' });
          });
      } catch (error) {
        if (cancelled) return;
        setStarting(false);
        const k = cameraErrorKind(error);
        if (k === 'unknown' && engine === 'wechat') {
          // 可能是自定义 worker 加载失败：尝试 zxing 兜底
          setEngine('zxing');
          return;
        }
        onFailureRef.current(mapCameraError(error));
      }
    })();

    return () => {
      cancelled = true;
      scannerRef.current = null;
      if (scanner) {
        try {
          scanner.stop();
        } catch {
          /* 已停 */
        }
        scanner.destroy();
      }
    };
  }, [active, nativeSupported, engine]);

  // 组件失活后 reset：下次打开重新优先 WeChat（失败再自动降级）
  useEffect(() => {
    if (active) return;
    setEngine('wechat');
    setReady(false);
    setStarting(false);
  }, [active]);

  const toggleTorch = () => {
    const scanner = scannerRef.current;
    if (!scanner) return;
    void scanner
      .setTorch(!torchOn)
      .then(() => {
        if (!scannerRef.current) return;
        setTorchOn(scanner.isTorchOn());
      })
      .catch(() => {});
  };

  const applyZoom = (value: number) => {
    const scanner = scannerRef.current;
    if (!scanner || !zoomRange) return;
    const clamped = Math.min(zoomRange[1], Math.max(zoomRange[0], value));
    setZoom(clamped);
    void scanner.setZoom(clamped).catch(() => {});
  };

  /* ------------------------------------------------------------------ 渲染 */
  if (!active) {
    return (
      <div
        className={`relative flex flex-col items-center justify-center gap-2 overflow-hidden rounded-card border border-border bg-surface-2 text-fg-subtle ${
          compact ? 'h-16 w-full' : 'aspect-square w-full'
        }`}
      >
        <CameraOff className="size-6" aria-hidden />
        <p className="text-[12px]">摄像头未启动</p>
      </div>
    );
  }

  if (nativeSupported) {
    return (
      <div
        className={`relative flex flex-col items-center justify-center gap-2 overflow-hidden rounded-card border border-border bg-surface-2 px-4 text-center ${
          compact ? 'h-16 w-full' : 'aspect-square w-full'
        }`}
      >
        {nativeClosed ? (
          <>
            <CameraOff className="size-6 text-fg-subtle" aria-hidden />
            <p className="text-[12px] text-fg-subtle">原生扫码已关闭</p>
            <button
              type="button"
              className="rounded-full bg-brand px-4 py-1.5 text-[12px] font-medium text-brand-fg"
              onClick={() => {
                setNativeClosed(false);
                setNativeSession((n) => n + 1);
              }}
            >
              重新扫码
            </button>
          </>
        ) : (
          <>
            <LoaderCircle className="size-5 animate-cp-spin text-brand" aria-hidden />
            <p className="text-[12px] text-fg-subtle">正在打开原生 WeChatQRCode 扫码…</p>
          </>
        )}
      </div>
    );
  }

  return (
    <div
      className="relative touch-none overflow-hidden rounded-card border border-border bg-surface-2"
      style={{ touchAction: 'none' }}
    >
      <video
        ref={videoRef}
        muted
        playsInline
        className={`w-full bg-black object-cover ${compact ? 'h-16' : 'aspect-square'}`}
      />

      {/* 四角取景提示：全画面识别，不要求二维码居中 */}
      <div className="pointer-events-none absolute inset-3" aria-hidden>
        <span className="absolute left-0 top-0 size-6 rounded-tl-[10px] border-l-2 border-t-2 border-white/80" />
        <span className="absolute right-0 top-0 size-6 rounded-tr-[10px] border-r-2 border-t-2 border-white/80" />
        <span className="absolute bottom-0 left-0 size-6 rounded-bl-[10px] border-b-2 border-l-2 border-white/80" />
        <span className="absolute bottom-0 right-0 size-6 rounded-br-[10px] border-b-2 border-r-2 border-white/80" />
      </div>

      {ready && (canTorch || zoomRange) ? (
        <div className="absolute inset-x-0 top-0 flex items-center gap-2 bg-black/40 px-3 py-2">
          {zoomRange ? (
            <>
              <input
                type="range"
                aria-label="缩放"
                min={zoomRange[0]}
                max={zoomRange[1]}
                step={Math.max(0.1, (zoomRange[1] - zoomRange[0]) / 20)}
                value={zoom}
                onChange={(event) => applyZoom(Number(event.target.value))}
                className="h-1 flex-1 accent-white"
              />
              <span className="w-10 text-right text-[11px] font-medium tabular-nums text-white/90">
                {zoom.toFixed(1)}×
              </span>
            </>
          ) : null}
          {canTorch ? (
            <button
              type="button"
              aria-label={torchOn ? '关闭手电筒' : '打开手电筒'}
              className={`grid size-11 shrink-0 place-items-center rounded-full active:bg-white/25 ${
                torchOn ? 'bg-white/35 text-white' : 'bg-white/15 text-white'
              }`}
              onClick={toggleTorch}
            >
              {torchOn ? <Zap className="size-4" /> : <ZapOff className="size-4" />}
            </button>
          ) : null}
        </div>
      ) : null}

      {starting ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-surface-2/90 text-fg-subtle">
          <LoaderCircle className="size-5 animate-cp-spin text-brand" aria-hidden />
          <p className="text-[12px]">
            {engine === 'wechat' ? '正在加载 WeChatQRCode 扫码引擎…' : '正在加载备用扫码引擎…'}
          </p>
        </div>
      ) : null}

      <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 bg-black/45 py-1.5 text-[11px] text-white">
        <LoaderCircle className="size-3 animate-cp-spin" aria-hidden />
        二维码在画面内即可，斜着/远处也能扫
      </div>
    </div>
  );
}
