/**
 * 相机帧解码区域规划（纯函数，可单测）。
 *
 * 目标：二维码可以在画面**任意位置**，不要求居中。
 *  - full：全画面，交给原生 ML / ZXing-C++ 处理大码、正常码与任意角落；
 *  - tl/tr/bl/br：2×2 重叠分块（每块 55%，中央重叠 10%），任意位置至少落入一块，
 *    再放大到约 1400px 长边，让远处很小的码也有足够采样像素；
 *  - center：中央 50% 再放大，照顾最远/最小且刚好在中心的码。
 *
 * 输出坐标都按 clamp 后的边界计算，不越出源帧。
 */

export type ScanMode = 'full' | 'center' | 'tl' | 'tr' | 'bl' | 'br';

/** 轮换顺序：先全画面（最快命中）；再四象限；最后中央放大 */
export const SCAN_MODES: readonly ScanMode[] = ['full', 'tl', 'tr', 'bl', 'br', 'center'];

export interface ScanRegion {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  outW: number;
  outH: number;
}

const FULL_MAX = 1920;
const TILE_TARGET = 1400;
const UPSCALE_MAX = 2.2;

function clampInt(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.round(v)));
}

export function scanRegion(mode: ScanMode, vw: number, vh: number): ScanRegion {
  const width = Math.max(2, Math.round(vw));
  const height = Math.max(2, Math.round(vh));

  if (mode === 'full') {
    const scale = Math.min(1, FULL_MAX / Math.max(width, height));
    return {
      sx: 0,
      sy: 0,
      sw: width,
      sh: height,
      outW: Math.max(2, Math.round(width * scale)),
      outH: Math.max(2, Math.round(height * scale)),
    };
  }

  let sw: number;
  let sh: number;
  let sx: number;
  let sy: number;
  if (mode === 'center') {
    sw = Math.max(2, Math.round(width * 0.5));
    sh = Math.max(2, Math.round(height * 0.5));
    sx = Math.round((width - sw) / 2);
    sy = Math.round((height - sh) / 2);
  } else {
    sw = Math.max(2, Math.round(width * 0.55));
    sh = Math.max(2, Math.round(height * 0.55));
    sx = mode === 'tr' || mode === 'br' ? width - sw : 0;
    sy = mode === 'bl' || mode === 'br' ? height - sh : 0;
  }
  sx = clampInt(sx, 0, width - sw);
  sy = clampInt(sy, 0, height - sh);
  sw = Math.min(sw, width - sx);
  sh = Math.min(sh, height - sy);
  const scale = Math.max(1, Math.min(UPSCALE_MAX, TILE_TARGET / Math.max(sw, sh)));
  return {
    sx,
    sy,
    sw,
    sh,
    outW: Math.max(2, Math.round(sw * scale)),
    outH: Math.max(2, Math.round(sh * scale)),
  };
}

/** 分块是否覆盖源画面里的任意点 (x,y)（用于单测与回归） */
export function regionContains(r: ScanRegion, x: number, y: number): boolean {
  return x >= r.sx && x <= r.sx + r.sw && y >= r.sy && y <= r.sy + r.sh;
}

/** 2×2 重叠分块是否覆盖整幅画面 */
export function quadrantTilesCover(vw: number, vh: number): boolean {
  const tiles = (['tl', 'tr', 'bl', 'br'] as const).map((m) => scanRegion(m, vw, vh));
  for (let y = 0; y <= vh; y += Math.max(1, Math.round(vh / 20))) {
    for (let x = 0; x <= vw; x += Math.max(1, Math.round(vw / 20))) {
      if (!tiles.some((r) => regionContains(r, x, y))) return false;
    }
  }
  return true;
}
