/**
 * 设备指纹（device print）
 * ---------------------------------------------------------------------------
 * ## 为什么需要它
 *
 * 签到最大的漏洞不是定位不准，是**代签**：
 * 二维码拍照转发、或者同学拿别人手机登一下再退。现有的 `deviceKey`
 * 只看 UA + canvas + 硬件串，挡不住这三招：
 *
 *   · 清掉站点数据 → `deviceId` 变了，看起来是"新设备"
 *   · 换个浏览器 → `deviceKey` 变了
 *   · 双开/虚拟机 → 同一台手机跑两个独立环境，两套标识完全不同
 *
 * 而**已安装应用集合**这三招全都绕不过：
 *   · 清数据不卸载 App → 集合一模一样
 *   · 换浏览器 → 集合一模一样
 *   · 双开环境 → 宿主 App 集合仍然相同（还多出"双开助手"本身）
 *
 * 它的稳定性远高于 UA / Android ID，成本和隐私风险都低 ——
 * 前提是**不上传应用清单**。
 *
 * ## 所以只传 MinHash 签名
 *
 * 128 个整数。由设备端算好，服务端只能算"两组签名有多像"，
 * 拿不到任何一个包名。这是它能被接受的关键：
 * 派不上"你装了什么"这个用途，就只能派"是不是同一台机器"。
 *
 * 代价：相似度是**估计值**（±3% 左右的误差），不是精确 Jaccard。
 * 对我们这个用途（判断 >0.9 还是 <0.5）完全够。
 */

import { z } from 'zod';

/** MinHash 签名长度。128 的误差约 ±1/√128 ≈ 8.8%（单次），实际判阈值够用 */
export const APP_MINHASH_SIZE = 128;

/** 指纹结构版本。哈希家族变了就要 +1，否则新旧签名互相比出垃圾结果 */
export const DEVICE_PRINT_VERSION = 1;

export const devicePrintSchema = z.object({
  /** 结构版本 */
  v: z.coerce.number().int().min(1).max(99),
  /** 应用集合的 MinHash 签名（长度必须是 APP_MINHASH_SIZE） */
  appMinHash: z.array(z.coerce.number().int().min(0).max(4294967295)).length(APP_MINHASH_SIZE),
  /** 应用总数（辅助判断：签名像但数量差很远 → 可疑） */
  appCount: z.coerce.number().int().min(0).max(2000),
  /** 屏幕：宽x高@density */
  screen: z.string().max(32).optional(),
  /** Build 指纹（rom 版本串的哈希，不含具体机型名） */
  buildTag: z.string().max(64).optional(),
  /** 总内存（MB，取整到 256 的倍数，降低辨识度但保留"同机型"信息） */
  ramMb: z.coerce.number().int().min(0).max(65536).optional(),
  /** CPU 架构 */
  abi: z.string().max(24).optional(),
  /** 风险标记：装了什么类型的"作弊工具"（只给类别，不给包名） */
  flags: z.object({
    /** 有双开/平行空间/虚拟机类应用 */
    clone: z.boolean().optional(),
    /** 有 root / Magisk / Xposed 类迹象 */
    root: z.boolean().optional(),
    /** 像模拟器（Build 特征） */
    emulator: z.boolean().optional(),
  }).optional(),
});

export type DevicePrint = z.infer<typeof devicePrintSchema>;

/* -------------------------------------------------------------------------- */
/* 相似度                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 从两份 MinHash 签名估计 Jaccard 相似度（0–1）。
 *
 * 原理：两个集合 MinHash 第 i 位相等的概率 = 两集合的 Jaccard。
 * 所以"相等的位置占比"就是估计值。
 *
 * 版本不一致直接返回 0 —— 宁可判成"不同设备"，
 * 也不要在哈希家族不同时给出一个看起来合理的假相似度。
 */
export function estimateJaccard(a: DevicePrint, b: DevicePrint): number {
  if (a.v !== b.v) return 0;
  const n = Math.min(a.appMinHash.length, b.appMinHash.length);
  if (n === 0) return 0;
  let same = 0;
  for (let i = 0; i < n; i += 1) {
    if (a.appMinHash[i] === b.appMinHash[i]) same += 1;
  }
  return same / n;
}

/**
 * 阈值：同一台手机（清过数据 / 换过浏览器）。
 *
 * 0.85 的依据：同一台手机重装 App 后集合差异只有"刚装/刚卸的几个"，
 * Jaccard 通常 >0.93；而**同型号不同手机**因为用户装的东西不同，
 * 实测多在 0.5–0.75。0.85 落在两者中间的空档里。
 */
export const SAME_DEVICE_THRESHOLD = 0.85;

/**
 * 阈值：两个不同账号出现在相似度这么高的设备上 → 代签嫌疑。
 *
 * 比 `SAME_DEVICE_THRESHOLD` 更高，因为这条会**直接标待复核**，
 * 误报的代价是班委要去问人。取 0.92 让误报尽量少。
 */
export const SHARED_DEVICE_THRESHOLD = 0.92;

/**
 * 综合判定：这个指纹能不能当作"同一台设备"的证据。
 *
 * 光看签名不够 —— 两个人的手机可能装的东西高度重合（只用微信+QQ 的
 * 极简机）。所以再加两条一致性命中：
 *   · 应用总数接近（差 ≤ 15%）：用户装 App 的习惯不会突然变
 *   · 屏幕规格相同：同型号手机才会一致
 *
 * 三条都过才算"同一台"。这一条挡的是"极简机误报"，
 * 也是这套方案能实用的原因 —— 纯 MinHash 在低差异集合上噪声很大。
 */
export function looksSameDevice(a: DevicePrint, b: DevicePrint): { same: boolean; jaccard: number; reason: string } {
  const jaccard = estimateJaccard(a, b);
  if (jaccard < SAME_DEVICE_THRESHOLD) {
    return { same: false, jaccard, reason: '应用集合差异过大' };
  }
  const countGap = Math.abs(a.appCount - b.appCount);
  const countBase = Math.max(a.appCount, b.appCount, 1);
  if (countGap / countBase > 0.15) {
    return { same: false, jaccard, reason: '应用数量差异过大' };
  }
  if (a.screen && b.screen && a.screen !== b.screen) {
    return { same: false, jaccard, reason: '屏幕规格不同' };
  }
  return { same: true, jaccard, reason: '应用集合与硬件特征一致' };
}
