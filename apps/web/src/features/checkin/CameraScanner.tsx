import { CameraOff, LoaderCircle, Minus, Plus, Zap, ZapOff } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { nextCamera, rankRearCameras, type CameraCandidate } from './camera-select';
import type {
  DecodeHintType as ZxingDecodeHintType,
  MultiFormatReader as ZxingMultiFormatReader,
} from '@zxing/library';

/** 原生 BarcodeDetector 的最小类型（TS DOM lib 尚未内置） */
interface NativeBarcodeDetector {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue?: string }>>;
}
interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}


/** 摄像头失败的归一化类型：界面据 kind 给不同的降级话术 */
export interface CameraFailure {
  kind: 'unsupported' | 'denied' | 'notfound' | 'busy' | 'unknown';
  message: string;
}

/** 把 DOMException 家族翻成人话（浏览器之间 name 已经很统一，只做兜底） */
export function mapCameraError(error: unknown): CameraFailure {
  const name = error instanceof Error ? error.name : '';
  const text = error instanceof Error ? error.message : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return {
        kind: 'denied',
        message: '摄像头权限被拒绝。请在地址栏的权限设置里允许摄像头后重试，或改用手动输入。',
      };
    case 'NotFoundError':
    case 'OverconstrainedError':
      return { kind: 'notfound', message: '没有检测到可用的摄像头，请改用手动输入。' };
    case 'NotReadableError':
    case 'AbortError':
      return { kind: 'busy', message: '摄像头被其它应用占用，关闭后重试，或改用手动输入。' };
    default:
      // html5-qrcode 在「找不到设备」时抛的是普通 Error，只能靠文案判断
      if (/not found|no camera|requested device/i.test(text)) {
        return { kind: 'notfound', message: '没有检测到可用的摄像头，请改用手动输入。' };
      }
      if (/permission|denied/i.test(text)) {
        return { kind: 'denied', message: '摄像头权限被拒绝，请在浏览器设置里允许后重试。' };
      }
      return {
        kind: 'unknown',
        message: text ? `摄像头启动失败：${text}` : '摄像头启动失败，请改用手动输入。',
      };
  }
}

export interface CameraScannerProps {
  /** 为 false 时立即释放摄像头（关闭弹窗/已识别到结果） */
  active: boolean;
  /** 识别到二维码内容（同一帧可能多次回调，由父组件去重） */
  onDetect: (text: string) => void;
  /** 启动失败（权限/无设备/不支持） */
  onFailure: (failure: CameraFailure) => void;
  /**
   * 紧凑模式：相机已经失败时把取景框压扁。
   * 失败后那块空框还占着大半屏，会把下面的手动输入和「找班委代签」挤出屏幕。
   */
  compact?: boolean;
}

/**
 * 扫码取景框。
 *
 * 用 **html5-qrcode** 而不是自己拼 zxing —— 它已经处理好这几件难做对的事：
 *   · 主摄选择：`facingMode: environment` 一次到位，不会落到长焦
 *   · 缩放/对焦/手电筒：`getRunningTrackCameraCapabilities()` 直接给
 *   · 连续扫描的帧调度与自动对焦
 *
 * 体积大（约 300KB）但**按需加载**：微信扫一扫是学生的主路径，网页内相机
 * 只在班委反向扫码或学生应急时用，那一次多等 300KB 完全值得。
 */
export function CameraScanner({ active, onDetect, onFailure, compact = false }: CameraScannerProps) {
  /** html5-qrcode 要一个真实 DOM 容器，它自己往里插 <video> */
  const rawId = useId();
  const containerId = `cp-scanner-${rawId.replace(/[:]/g, '')}`;

  const scannerRef = useRef<{
    stop: () => Promise<void>;
    clear: () => void;
    getRunningTrackCameraCapabilities: () => {
      zoomFeature: () => {
        isSupported: () => boolean;
        min: () => number;
        max: () => number;
        step: () => number;
        value: () => number;
        apply: (v: number) => boolean;
      };
      torchFeature?: () => {
        isSupported: () => boolean;
        apply: (on: boolean) => boolean;
      };
    };
  } | null>(null);

  const detectRef = useRef(onDetect);
  const failureRef = useRef(onFailure);
  detectRef.current = onDetect;
  failureRef.current = onFailure;

  const [ready, setReady] = useState(false);
  const [zoomCaps, setZoomCaps] = useState<{ min: number; max: number; step: number } | null>(null);
  /**
   * 软件缩放倍率。iOS Safari 不暴露 `zoom` 约束（`zoomFeature().isSupported()` 为 false），
   * 绝大多数 iPhone 上硬件变焦不可用 —— 但 `touch-action: none` 又把页面缩放手势吃掉了，
   * 结果学生双指捏合「什么都不发生」。这里用 CSS `scale` 兜底，至少有视觉反馈。
   */
  const [softZoom, setSoftZoom] = useState(1);
  /** 取景框外层容器：挂 Safari 专有 gesture 监听用 */
  const hostRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [torch, setTorch] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);

  /* --------------------------------------------------- 多摄（静默切换）的状态 */

  /** 排好序的后置摄像头列表（主摄在前） */
  const camerasRef = useRef<CameraCandidate[]>([]);
  /** 当前正在用的 deviceId */
  const currentDeviceRef = useRef<string | undefined>(undefined);
  /** 最近一次成功识别到码的时刻，用于判断"是不是卡住了" */
  const lastHitRef = useRef<number>(0);
  /** 已经自动切换过几次（防止无限轮换） */
  const switchedRef = useRef(0);

  useEffect(() => {
    if (!active) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      failureRef.current({
        kind: 'unsupported',
        message: '当前环境无法调用摄像头（浏览器不支持，或页面不是 HTTPS / localhost）。可改用手动输入。',
      });
      return;
    }

    let disposed = false;
    /** 多摄轮换的定时器；卸载时必须清掉，否则会对着已停止的扫描器调 switch */
    let stallTimer: number | undefined;

    // 每次重新进入扫描页都从干净状态开始
    camerasRef.current = [];
    currentDeviceRef.current = undefined;
    lastHitRef.current = Date.now();
    switchedRef.current = 0;

    void (async () => {
      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
        if (disposed) return;

        const scanner = new Html5Qrcode(containerId, {
          verbose: false,
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          // Android Chrome/WebView 上优先用系统 ML BarcodeDetector，比 jsQR 更抗倾斜/小码
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        });
        scannerRef.current = scanner as unknown as typeof scannerRef.current;

        /**
         * 启动（或重启）扫描器。
         *
         * 抽成函数是因为多摄切换需要「停掉再用另一个 deviceId 起来」，
         * 配置必须两处完全一致，否则切换后取景框、fps 都会变。
         */
        /**
         * 请求原生高分辨率取景。
         *
         * 原来只传 `{ facingMode: 'environment' }`，浏览器常给 640×480；
         * 现在 ideal 1920×1080，给「很远的小码」留足像素。用 ideal 而非 exact，
         * 设备不支持时会自动降级，不会启动失败。
         */
        const buildVideoConstraints = (target: string | MediaTrackConstraints): MediaTrackConstraints => {
          const base: MediaTrackConstraints =
            typeof target === 'string'
              ? { deviceId: { exact: target } }
              : target;
          return {
            ...base,
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          };
        };

        const startScanner = async (target: string | MediaTrackConstraints) => {
          const videoConstraints = buildVideoConstraints(target);
          await scanner.start(
            videoConstraints,
            {
              // 高分辨率独立解码循环（见下方 effect）负责主识别；html5-qrcode 低分辨率兜底即可
              fps: 8,
              // 取景框按容器自适应，留出边距，别贴着边缘（边缘畸变大，解码率低）
              qrbox: (w: number, h: number) => {
                const edge = Math.floor(Math.min(w, h) * 0.68);
                return { width: edge, height: edge };
              },
              aspectRatio: 1,
              // 允许画幅翻转：部分安卓机后置也有镜像模式，关掉反而扫不到
              disableFlip: false,
              // 传了 videoConstraints 后 html5-qrcode 用它来 getUserMedia，不再用第一个参数
              videoConstraints,
            },
            (text: string) => {
              if (disposed || !text) return;
              lastHitRef.current = Date.now();
              detectRef.current(text);
            },
            // 每帧「没识别到」都会回调这里，属于正常现象，不能当成错误弹出
            () => {},
          );
        };

        // 先用 facingMode 起步：它一定能出画面，
        // 之后再去枚举设备、换成更合适的后置（见下方 upgradeCamera）。
        await startScanner({ facingMode: 'environment' });

        if (disposed) {
          try {
            const stopping = scanner.stop();
            if (stopping && typeof (stopping as Promise<void>).then === 'function') {
              await (stopping as Promise<void>).catch(() => {});
            }
          } catch { /* 没起来过 */ }
          try { scanner.clear(); } catch { /* 容器已卸载 */ }
          return;
        }

        setReady(true);

        /** 读一次变焦/手电能力。换镜头后要重新读 —— 每颗镜头能力不同 */
        const refreshCapabilities = () => {
          try {
            const caps = scanner.getRunningTrackCameraCapabilities();
            const z = caps.zoomFeature();
            if (z.isSupported()) {
              const lo = z.min();
              const hi = z.max();
              const cur = z.value();
              setZoomCaps({ min: lo, max: hi, step: z.step() || 0.1 });
              // value() 在部分机型返回 null，退回到最小值
              setZoom(typeof cur === 'number' && Number.isFinite(cur) ? cur : lo);
            } else {
              setZoomCaps(null);
            }
            const t = caps.torchFeature?.();
            setHasTorch(Boolean(t?.isSupported()));
          } catch {
            // 能力读取失败不影响扫码，保持默认（软件缩放）即可
            setZoomCaps(null);
          }
        };
        refreshCapabilities();

        const currentDeviceId = (): string | undefined => {
          try {
            const settings = (
              scanner as unknown as { getRunningTrackSettings?: () => MediaTrackSettings }
            ).getRunningTrackSettings?.();
            return settings?.deviceId || undefined;
          } catch {
            return undefined;
          }
        };

        /**
         * 静默换到另一颗摄像头。
         *
         * ## 为什么必须兜底
         *
         * `stop()` 成功、`start(deviceId)` 失败的话，扫描器就停在"已停"状态，
         * 画面全黑而用户不知道发生了什么。所以失败时立刻退回
         * `facingMode: 'environment'`，保证至少还有画面。
         *
         * @returns 是否真的换过去了
         */
        const switchCamera = async (deviceId: string): Promise<boolean> => {
          if (disposed) return false;
          try {
            await scanner.stop();
            await startScanner(deviceId);
            currentDeviceRef.current = deviceId;
            switchedRef.current += 1;
            lastHitRef.current = Date.now();
            refreshCapabilities();
            return true;
          } catch {
            try {
              await startScanner({ facingMode: 'environment' });
              currentDeviceRef.current = currentDeviceId();
              refreshCapabilities();
            } catch {
              // 连后置都起不来：交给外层错误处理，别再掩盖
              if (!disposed) failureRef.current(mapCameraError(new Error('camera_switch_failed')));
            }
            return false;
          }
        };

        /**
         * 枚举后置摄像头，优先主摄。
         *
         * `enumerateDevices()` 的 label 只有在拿到摄像头权限后才非空，
         * 所以必须在 `start()` 之后调用 —— 此时才有真实标签可判断
         * "哪颗是超广角、哪颗是微距"。
         */
        void (async () => {
          try {
            if (disposed || !navigator.mediaDevices?.enumerateDevices) return;
            const all = await navigator.mediaDevices.enumerateDevices();
            if (disposed) return;

            const ranked = rankRearCameras(all);
            camerasRef.current = ranked;
            const now = currentDeviceId();
            currentDeviceRef.current = now;

            /**
             * 当前用的不是最优那颗才换。浏览器默认给的多半就是主摄，
             * 这时不折腾 —— 每次重启都有一次短暂黑屏。
             */
            const best = ranked[0];
            if (best?.deviceId && best.deviceId !== now) {
              await switchCamera(best.deviceId);
            }
          } catch {
            // 枚举失败就继续用当前这颗，不影响扫码
          }
        })();

        /**
         * 卡住了就换下一颗后置。
         *
         * 12 秒内一次都没识别到，说明要么画面里没有码、要么这颗镜头
         * 在当前的拍摄距离下根本看不清。两种情况换一颗都无害；
         * 最多换 2 次，避免在"确实没有码"时一直轮换耗电。
         */
        // 组件可能在这之前就卸载了（cleanup 已跑过，不会再清这个 timer）
        if (!disposed) stallTimer = window.setInterval(() => {
          if (disposed) return;
          if (camerasRef.current.length < 2) return;
          if (switchedRef.current >= 2) return;
          if (!lastHitRef.current) lastHitRef.current = Date.now();
          if (Date.now() - lastHitRef.current < 12_000) return;

          const next = nextCamera(camerasRef.current, currentDeviceRef.current);
          if (next) void switchCamera(next.deviceId);
        }, 4000);
      } catch (error) {
        if (!disposed) failureRef.current(mapCameraError(error));
      }
    })();

    return () => {
      disposed = true;
      if (stallTimer !== undefined) window.clearInterval(stallTimer);
      camerasRef.current = [];
      currentDeviceRef.current = undefined;
      const scanner = scannerRef.current;
      scannerRef.current = null;
      setReady(false);
      setZoomCaps(null);
      setZoom(1);
      setTorch(false);
      setHasTorch(false);
      if (scanner) {
        /**
         * html5-qrcode 的 stop() 在「相机还没真正启动」时**同步 throw 一个字符串**
         * （`Cannot stop, scanner is not running or paused.`），不是返回 rejected Promise，
         * 所以 `.catch()` 接不住 —— 而这个 throw 发生在 React 的 cleanup 里，
         * 会被错误边界当成渲染异常，整页崩成「页面加载失败」。
         *
         * 典型触发：没有摄像头的环境点「我要签到」，start() 失败 → 组件卸载 → 这里炸。
         */
        try {
          const stopping = scanner.stop();
          if (stopping && typeof (stopping as Promise<void>).then === 'function') {
            void (stopping as Promise<void>)
              .then(() => {
                try { scanner.clear(); } catch { /* 容器已卸载 */ }
              })
              .catch(() => { /* 已经停了 */ });
          } else {
            try { scanner.clear(); } catch { /* 同上 */ }
          }
        } catch {
          // 相机没起来就卸载，属于正常路径
        }
      }
    };
  }, [active, containerId]);

  /* ------------------------------------------------------- 高分辨率独立解码 */

  /**
   * html5-qrcode 的扫描画布按取景框 CSS 尺寸（手机上约 240px）创建，1080p 画面
   * 被重采样到 240px 后，小二维码只剩十几个像素，斜一点更认不出来。
   *
   * 这里直接读原生分辨率的 <video>，在多尺度中央区域上独立解码：
   *  - 支持 BarcodeDetector（Android Chrome/WebView）时用系统 ML 检测，抗倾斜/小码最强；
   *  - 否则按需加载 ZXing（TRY_HARDER）在原生分辨率上解码（iOS / 微信 X5 等）；
   *  - 72% / 50%（小码再放大采样）/ 90%（稍偏的码）三轮轮换；
   *  - html5-qrcode 自己的低分辨率解码保留兜底，识别到任一结果都会走 onDetect。
   */
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: number | undefined;
    let detector: NativeBarcodeDetector | null = null;
    let reader: ZxingMultiFormatReader | null = null;
    let zxing: typeof import('@zxing/library') | null = null;
    let initPromise: Promise<void> | null = null;
    let nativeFailed = false;
    let detectorErrors = 0;
    let lastValue = '';
    let lastAt = 0;
    let tick = 0;
    let busy = false;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const initDecoder = () => {
      if (initPromise) return initPromise;
      initPromise = (async () => {
        if (!nativeFailed) {
          const Ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor }).BarcodeDetector;
          if (Ctor) {
            try {
              const formats = await Ctor.getSupportedFormats?.();
              if (!formats || formats.includes('qr_code')) {
                detector = new Ctor({ formats: ['qr_code'] });
                return;
              }
            } catch {
              /* 原生构造失败，降级 ZXing */
            }
          }
        }
        try {
          const mod = await import('@zxing/library');
          const hints = new Map<ZxingDecodeHintType, unknown>();
          hints.set(mod.DecodeHintType.TRY_HARDER, true);
          hints.set(mod.DecodeHintType.POSSIBLE_FORMATS, [mod.BarcodeFormat.QR_CODE]);
          const r = new mod.MultiFormatReader();
          r.setHints(hints);
          zxing = mod;
          reader = r;
        } catch {
          /* 两种解码器都没起来：交给 html5-qrcode 内置解码兜底 */
        }
      })();
      return initPromise;
    };

    const emit = (text: string) => {
      const now = Date.now();
      // 高分辨率先识别到也刷新「卡住换摄像头」计时器
      lastHitRef.current = now;
      if (text === lastValue && now - lastAt < 1000) return;
      lastValue = text;
      lastAt = now;
      detectRef.current(text);
    };

    const schedule = (ms: number) => {
      if (stopped) return;
      timer = window.setTimeout(() => void run(), ms);
    };

    const run = async () => {
      if (stopped || busy) return;
      busy = true;
      let available = true;
      try {
        const video = document
          .getElementById(containerId)
          ?.querySelector('video') as HTMLVideoElement | null;
        if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
          return;
        }
        if (!detector && !reader) {
          await initDecoder();
        }
        if (stopped) return;
        if (!detector && !reader) {
          available = false;
          return;
        }
        if (!ctx) {
          available = false;
          return;
        }

        const vw = video.videoWidth;
        const vh = video.videoHeight;
        const minSide = Math.min(vw, vh);
        const ratio = [0.72, 0.5, 0.9][tick % 3] ?? 0.72;
        tick += 1;
        const srcSide = Math.max(2, Math.floor(minSide * ratio));
        const sx = Math.max(0, Math.floor((vw - srcSide) / 2));
        const sy = Math.max(0, Math.floor((vh - srcSide) / 2));
        // 50% 中央裁切时做双线性放大（小码模块更有机会被识别），其它保持原生分辨率
        const out =
          ratio <= 0.5
            ? Math.min(1100, Math.max(760, srcSide * 2))
            : Math.min(1280, srcSide);
        if (canvas.width !== out || canvas.height !== out) {
          canvas.width = out;
          canvas.height = out;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(video, sx, sy, srcSide, srcSide, 0, 0, out, out);

        let text = '';
        if (detector) {
          try {
            const results = await detector.detect(canvas);
            text = results.map((r) => r.rawValue ?? '').find(Boolean) ?? '';
            detectorErrors = 0;
          } catch {
            detectorErrors += 1;
            // 个别环境声明支持但 detect(canvas) 持续抛错 → 三条后切 ZXing
            if (detectorErrors >= 3) {
              detector = null;
              nativeFailed = true;
              initPromise = null;
            }
          }
        } else if (reader && zxing) {
          try {
            const source = new zxing.HTMLCanvasElementLuminanceSource(canvas, true);
            const bitmap = new zxing.BinaryBitmap(new zxing.HybridBinarizer(source));
            text = reader.decodeWithState(bitmap).getText();
          } catch {
            /* NotFoundException：这一帧没找到码，属于正常 */
          }
        }
        if (!stopped && text) emit(text);
      } finally {
        busy = false;
        if (!stopped && available) schedule(detector ? 72 : 105);
      }
    };

    schedule(120);
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [active, containerId]);

  /* ------------------------------------------------------------- 缩放 / 手电 */

  const applyZoom = (next: number) => {
    const scanner = scannerRef.current;
    if (!scanner || !zoomCaps) return;
    const clamped = Math.min(zoomCaps.max, Math.max(zoomCaps.min, next));
    setZoom(clamped);
    try {
      scanner.getRunningTrackCameraCapabilities().zoomFeature().apply(clamped);
    } catch {
      /* 个别机型声明支持但 apply 会抛，静默忽略 */
    }
  };

  const toggleTorch = () => {
    const scanner = scannerRef.current;
    if (!scanner) return;
    const next = !torch;
    try {
      scanner.getRunningTrackCameraCapabilities().torchFeature?.()?.apply(next);
      setTorch(next);
    } catch {
      /* 忽略 */
    }
  };

  /* ------------------------------------------------------------- 双指捏合 */

  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);

  const distanceOf = () => {
    const pts = [...pointersRef.current.values()];
    if (pts.length < 2) return null;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size === 2) {
      const dist = distanceOf();
      // 记录手势起点：硬件变焦可用就记硬件倍率，否则记软件倍率
      if (dist) pinchRef.current = { dist, zoom: zoomCaps ? zoom : softZoom * 100 };
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    // 双指操作时吃掉事件，别让浏览器拿去缩放页面
    if (pointersRef.current.size >= 2) event.preventDefault();
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const base = pinchRef.current;
    const dist = distanceOf();
    if (!base || !base.dist || !dist) return;
    const ratio = dist / base.dist;
    if (zoomCaps) {
      applyZoom(base.zoom * ratio);
    } else {
      // 软件缩放：1×–3×，够看清远处的小码
      const next = Math.min(3, Math.max(1, (base.zoom / 100) * ratio));
      setSoftZoom(next);
    }
  };



  const endPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
  };

  /** 软件缩放落到 video 上：没有硬件变焦时这是唯一的视觉反馈 */
  useEffect(() => {
    if (zoomCaps) return; // 硬件变焦可用时不叠加 CSS 缩放，否则双重放大
    const el = typeof document !== 'undefined' ? document.getElementById(containerId) : null;
    const video = el?.querySelector('video');
    if (!video) return;
    video.style.transform = softZoom > 1 ? `scale(${softZoom})` : '';
    video.style.transformOrigin = 'center center';
    video.style.transition = 'transform 80ms linear';
  }, [softZoom, zoomCaps, containerId, ready]);

  /**
   * Safari 专有的 `gesturestart/gesturechange`：`touch-action: none` 在老 WKWebView /
   * 微信 X5 上不生效时，靠它兜底挡住「缩放整个网页」。
   *
   * 用 effect 统一 add/remove。原来把 addEventListener 写在 JSX 的内联 ref 回调里 ——
   * 内联 ref 每次渲染都是新引用，React 会先 ref(null) 再 ref(el)，而回调开头
   * `if (!el) return` 把清理跳过了，于是每渲染一次就多挂 2 个监听、永不移除。
   * 捏合时 setSoftZoom 在每个 pointermove 都渲染，监听器能堆到几十个。
   */
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const block = (event: Event) => event.preventDefault();
    host.addEventListener('gesturestart', block, { passive: false });
    host.addEventListener('gesturechange', block, { passive: false });
    return () => {
      host.removeEventListener('gesturestart', block);
      host.removeEventListener('gesturechange', block);
    };
  }, []);

  const hasZoom = Boolean(zoomCaps) || softZoom > 1;

  return (
    <div
      ref={hostRef}
      className="relative touch-none overflow-hidden rounded-card border border-border bg-surface-2"
      /*
        `touch-action: none` 是关键：不加的话双指捏合会被浏览器当成「缩放整个网页」，
        画面被放大、取景框错位，而摄像头其实一点没变焦。
        这个区域本来就不需要页面滚动，吃掉手势是合理的。
      */
      style={{ touchAction: 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onPointerLeave={endPointer}
    >
      {/* html5-qrcode 往这里插 video，它自己管尺寸 */}
      <div
        id={containerId}
        className={compact ? 'h-16 w-full [&_*]:touch-none [&_canvas]:hidden [&_video]:size-full [&_video]:object-cover' : 'aspect-square w-full [&_*]:touch-none [&_canvas]:hidden [&_video]:size-full [&_video]:object-cover'}
        style={softZoom > 1 ? { ['--cp-soft-zoom' as string]: String(softZoom) } : undefined}
      />

      {/* 取景辅助框：纯装饰，压在上面 */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="size-[68%] rounded-[16px] border-2 border-white/70 shadow-[0_0_0_9999px_rgba(0,0,0,0.22)]" />
      </div>

      {/* 缩放 + 手电 */}
      {ready && (hasZoom || hasTorch) ? (
        <div className="absolute inset-x-0 top-0 flex items-center gap-2 bg-black/40 px-3 py-2">
          {/*
            滑块只在**拿到硬件变焦能力**时渲染。

            这里踩过一个会白屏的坑（2026-12-09）：
            原来的条件是 `hasZoom`，而
            `hasZoom = Boolean(zoomCaps) || softZoom > 1` ——
            设备没有硬件变焦时，双指捏合会走软件缩放（CSS transform），
            `softZoom` 变成 > 1 于是 `hasZoom` 为真，
            但 `zoomCaps` 仍是 null，滑块的 `zoomCaps!.min` 立刻抛
            `Cannot read properties of null (reading 'min')`，
            整个取景组件崩掉。

            所以判断条件必须是 `zoomCaps` 本身，不能用"能不能缩放"这个派生值。
          */}
          {zoomCaps ? (
            <>
              <button
                type="button"
                aria-label="缩小"
                className="grid size-11 place-items-center rounded-full bg-white/15 text-white active:bg-white/25"
                onClick={() => applyZoom(zoom - zoomCaps.step * 2)}
              >
                <Minus className="size-4" />
              </button>
              <input
                type="range"
                aria-label="缩放"
                min={zoomCaps.min}
                max={zoomCaps.max}
                step={zoomCaps.step}
                value={zoom}
                onChange={(event) => applyZoom(Number(event.target.value))}
                className="h-1 flex-1 accent-white"
              />
              <button
                type="button"
                aria-label="放大"
                className="grid size-11 place-items-center rounded-full bg-white/15 text-white active:bg-white/25"
                onClick={() => applyZoom(zoom + zoomCaps.step * 2)}
              >
                <Plus className="size-4" />
              </button>
              <span className="w-10 text-right text-[11px] font-medium tabular-nums text-white/90">
                {zoom.toFixed(1)}×
              </span>
            </>
          ) : softZoom > 1 ? (
            /**
             * 软件缩放模式：没有硬件变焦可以调，但要让用户能缩回去 ——
             * 否则只能反向捏合，很容易卡在放大状态出不来。
             */
            <button
              type="button"
              className="ml-auto rounded-full bg-white/15 px-3 py-2 text-[12px] font-medium tabular-nums text-white active:bg-white/25"
              onClick={() => setSoftZoom(1)}
            >
              复位 {softZoom.toFixed(1)}×
            </button>
          ) : null}
          {hasTorch ? (
            <button
              type="button"
              aria-label={torch ? '关闭手电筒' : '打开手电筒'}
              className={`grid size-11 shrink-0 place-items-center rounded-full active:bg-white/25 ${
                torch ? 'bg-white/35 text-white' : 'bg-white/15 text-white'
              }`}
              onClick={toggleTorch}
            >
              {torch ? <Zap className="size-4" /> : <ZapOff className="size-4" />}
            </button>
          ) : null}
        </div>
      ) : null}

      {!active ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-surface-2 text-fg-subtle">
          <CameraOff className="size-6" aria-hidden />
          <p className="text-[12px]">摄像头未启动</p>
        </div>
      ) : null}

      <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 bg-black/45 py-1.5 text-[11px] text-white">
        <LoaderCircle className="size-3 animate-cp-spin" aria-hidden />
        {hasZoom ? '对准二维码 · 双指可缩放' : '对准大屏上的活动二维码'}
      </div>
    </div>
  );
}
