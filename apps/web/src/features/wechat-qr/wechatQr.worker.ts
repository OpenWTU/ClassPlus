/// <reference lib="webworker" />
/**
 * WeChatQRCode WASM Worker，实现 qr-camera-scanner 的 DecoderClient 协议。
 *
 * 相机生命周期（权限、设备选择、手切、缩放、手电、可见性）由开源库
 * `qr-camera-scanner` 管理；这里只负责把帧交给自编译的 OpenCV 5.1.0 +
 * wechat_qrcode（SSD 检测 + QRSR + zxing 解码）并返回结果。
 *
 * 第一阶段全画面识别；未命中时每两帧再做一块 2×2 重叠分块/中央放大，
 * 保证二维码不在中央也能被扫到，同时避免每帧都做多次推理。
 */
import createWeChatQRCodeModule from './vendor/wq-runtime.js';
import wqWasmUrl from './vendor/wq.wasm?url';
import detectModelUrl from './vendor/detect.onnx?url';
import srModelUrl from './vendor/sr.onnx?url';

declare const self: DedicatedWorkerGlobalScope;

type Point = { x: number; y: number };
type Code = { data: string; format: 'qr_code'; cornerPoints: Point[] };
type Raw = {
  ok: boolean;
  count: number;
  ms: number;
  results?: Array<{ text: string; points?: number[][] }>;
  error?: string;
};

const Q = self as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

let modulePromise: Promise<any> | null = null;
let mod: any = null;
let readyPromise: Promise<void> | null = null;
let framePtr = 0;
let frameCap = 0;
let frameCounter = 0;
let tileCursor = 0;
/** 多码同帧时轮换首码：qr-camera-scanner 每帧只投递 results[0] */
let resultCursor = 0;

const TILE_MODES = ['tl', 'tr', 'bl', 'br', 'center'] as const;
type TileMode = (typeof TILE_MODES)[number];

function post(id: number, payload: Record<string, unknown>): void {
  Q.postMessage({ id, ...payload });
}

function cstr(module: any, value: string): number {
  const ptr = module._malloc(value.length * 3 + 1);
  module.stringToUTF8(value, ptr, value.length * 3 + 1);
  return ptr;
}

async function loadBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`模型下载失败 (${res.status}): ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function ensureReady(): Promise<void> {
  if (mod) return;
  if (!readyPromise) {
    readyPromise = (async () => {
      if (!modulePromise) {
        modulePromise = createWeChatQRCodeModule({
          locateFile: (path: string) => (path.endsWith('.wasm') ? wqWasmUrl : path),
          print: () => {},
          printErr: () => {},
          noInitialRun: true,
        });
      }
      const [module, detectBytes, srBytes] = await Promise.all([
        modulePromise,
        loadBytes(detectModelUrl),
        loadBytes(srModelUrl),
      ]);
      mod = module;
      try {
        module.FS.mkdir('/models');
      } catch {
        /* 已存在 */
      }
      module.FS.writeFile('/models/detect.onnx', detectBytes);
      module.FS.writeFile('/models/sr.onnx', srBytes);
      const p1 = cstr(module, '/models/detect.onnx');
      const p2 = cstr(module, '/models/sr.onnx');
      try {
        const rc = module._wq_init(p1, p2);
        if (rc !== 0) {
          const err = module.UTF8ToString(module._wq_last_error?.() ?? 0) || 'wq_init failed';
          throw new Error(err);
        }
      } finally {
        module._free(p1);
        module._free(p2);
      }
    })().catch((error) => {
      readyPromise = null;
      mod = null;
      modulePromise = null;
      throw error;
    });
  }
  await readyPromise;
}

function scanRaw(data: Uint8ClampedArray, width: number, height: number, dx = 0, dy = 0): Code[] {
  if (!mod) return [];
  const bytes = width * height * 4;
  if (bytes > frameCap) {
    if (framePtr) mod._free(framePtr);
    frameCap = bytes;
    framePtr = mod._malloc(frameCap);
  }
  mod.HEAPU8.set(data, framePtr);
  mod._wq_scan(framePtr, width, height, width * 4, 2, 0);
  const json = mod.UTF8ToString(mod._wq_result_json());
  if (!json) return [];
  const parsed = JSON.parse(json) as Raw;
  if (!parsed?.ok || !Array.isArray(parsed.results)) return [];
  return parsed.results
    .filter((r) => typeof r.text === 'string' && r.text.length > 0)
    .map((r) => ({
      data: r.text,
      format: 'qr_code' as const,
      cornerPoints: (r.points ?? []).map((p) => ({ x: (p[0] ?? 0) + dx, y: (p[1] ?? 0) + dy })),
    }));
}

function cropTile(
  image: ImageData,
  mode: TileMode,
): { data: Uint8ClampedArray; width: number; height: number; sx: number; sy: number } {
  const vw = image.width;
  const vh = image.height;
  let sw: number;
  let sh: number;
  let sx: number;
  let sy: number;
  if (mode === 'center') {
    sw = Math.max(2, Math.round(vw * 0.5));
    sh = Math.max(2, Math.round(vh * 0.5));
    sx = Math.round((vw - sw) / 2);
    sy = Math.round((vh - sh) / 2);
  } else {
    sw = Math.max(2, Math.round(vw * 0.55));
    sh = Math.max(2, Math.round(vh * 0.55));
    sx = mode === 'tr' || mode === 'br' ? vw - sw : 0;
    sy = mode === 'bl' || mode === 'br' ? vh - sh : 0;
  }
  const out = new Uint8ClampedArray(sw * sh * 4);
  const src = image.data;
  const stride = vw * 4;
  for (let y = 0; y < sh; y++) {
    const from = (sy + y) * stride + sx * 4;
    out.set(src.subarray(from, from + sw * 4), y * sw * 4);
  }
  return { data: out, width: sw, height: sh, sx, sy };
}

async function decodeImage(image: ImageData | ImageBitmap): Promise<Code[]> {
  await ensureReady();
  let img: ImageData;
  if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) {
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable');
    ctx.drawImage(image, 0, 0);
    img = ctx.getImageData(0, 0, image.width, image.height);
    image.close();
  } else {
    img = image as ImageData;
  }
  const full = scanRaw(img.data, img.width, img.height);
  if (full.length > 0) return full;

  // 全画面未命中：每两帧做一次分块/中央放大（2×2 重叠 + 中央），覆盖任意位置的小码
  frameCounter += 1;
  if (frameCounter % 2 === 0) {
    const mode = TILE_MODES[tileCursor % TILE_MODES.length]!;
    tileCursor += 1;
    const tile = cropTile(img, mode);
    return scanRaw(tile.data, tile.width, tile.height, tile.sx, tile.sy);
  }
  return [];
}

Q.onmessage = async (event: MessageEvent) => {
  const message = event.data as
    | { id: number; type: 'init'; formats?: string[]; wasmUrl?: string; preferNative?: boolean }
    | { id: number; type: 'decode'; image?: ImageData | ImageBitmap; measure?: boolean }
    | null;
  if (!message || typeof message.id !== 'number') return;
  try {
    if (message.type === 'init') {
      await ensureReady();
      const canBitmap = typeof OffscreenCanvas !== 'undefined' && typeof ImageBitmap !== 'undefined';
      post(message.id, { engine: 'wechat', acceptsBitmap: canBitmap });
      return;
    }
    if (message.type === 'decode') {
      if (!message.image) throw new Error('decode message missing image');
      let results: Code[] = [];
      try {
        results = await decodeImage(message.image);
        if (results.length > 1) {
          const shift = resultCursor % results.length;
          resultCursor += 1;
          if (shift) results = [...results.slice(shift), ...results.slice(0, shift)];
        }
      } catch {
        // 单帧解码失败不终止 worker，下一帧继续
        const maybeBitmap = message.image as ImageBitmap;
        if (maybeBitmap && typeof maybeBitmap.close === 'function') maybeBitmap.close();
        results = [];
      }
      post(message.id, { results, luma: null });
    }
  } catch (error) {
    const text = String((error as { message?: string })?.message ?? error ?? 'wechat worker error');
    post(message.id, { error: text, fatal: message.type === 'init' });
  }
};
