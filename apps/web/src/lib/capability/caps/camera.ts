/**
 * A1 相机 / A2 手电筒 —— 只做"该不该试"的判断，不重复实现取景逻辑。
 *
 * 取景、解码、变焦、手势都在 `features/checkin/CameraScanner.tsx`（用
 * `html5-qrcode`，已处理好主摄选择、软变焦、错误归一化）。这里不做第二套
 * —— 那份实现是真机调过的，重写只会引入回归。
 *
 * 本模块的职责只有两件：
 *  1. **事前劝退**：微信 X5 内核里 `getUserMedia` 基本不可用。硬试的结果是
 *     用户对着黑屏等 3 秒超时，然后收到一句看不懂的错误。不如一开始就说
 *     "可以手动输入或让班委代签"。
 *  2. **手电筒的渲染决策**：不支持时按钮**不渲染**（不是灰掉）。
 */

import { capabilities } from '../probe';
import { host } from '../host';

export interface CameraDecision {
  /** 是否值得尝试启动摄像头 */
  shouldTry: boolean;
  /** 不该试时，给用户看的替代路径说明 */
  guidance?: string;
  /** 是否允许渲染手电筒按钮（只在相机启动后才有意义） */
  allowTorchButton: boolean;
}

/**
 * 微信内不给尝试机会。
 *
 * 依据：微信 Android 用 X5 内核，`getUserMedia` 从 2021 起逐步放开但仍
 * 大量机型不可用；微信 iOS 用 WKWebView 且有自己的权限层，行为不一致。
 * 与其让一半人转圈，不如让所有人走确定的替代路径 —— 扫码签到本来就有
 * 「手动输入签到码」和「让班委代签」两条兜底。
 */
const WECHAT_GUIDANCE =
  '微信里打不开摄像头。可以手动输入签到码，或让班委代签；也可以点右上角「…」→「在浏览器打开」。';

/** 不支持时的通用替代路径（`W-A-30` 逐字文案） */
const GENERIC_GUIDANCE =
  '摄像头用不了（无权限或本机没有相机）。可以手动输入签到码，或让班委代签。';

export function cameraDecision(): CameraDecision {
  const caps = capabilities();
  const h = host();

  if (caps.camera === 'no') {
    return {
      shouldTry: false,
      guidance: h.kind === 'wechat' ? WECHAT_GUIDANCE : GENERIC_GUIDANCE,
      allowTorchButton: false,
    };
  }

  return {
    shouldTry: true,
    // 手电筒：Safari 没有 torch 能力查询，标 partial 时也不渲染按钮
    // —— 渲染了也是点了没反应的死按钮，比不渲染更糟（`W-A-32`）
    allowTorchButton: caps.torch === 'yes',
  };
}

/**
 * 识别失败多次后的引导（`W-A-31` 逐字文案）。
 *
 * 注意**不得**自动跳到手动输入 —— 学生会不知道自己在哪一步，
 * 以为扫码成功了。只加一句提示，入口一直在下方。
 */
export const SCAN_RETRY_HINT = '扫不出来？试试拉开距离、避开反光，或手动输入。';

/** 触发条件：连续 3 次识别失败（或 15 秒无有效帧） */
export const SCAN_RETRY_THRESHOLD = 3;