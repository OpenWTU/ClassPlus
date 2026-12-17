/**
 * 到场证据（presence）契约
 * ---------------------------------------------------------------------------
 * 用途：辅助签到/签退判定，以及签到申诉时的客观依据。
 *
 * 为什么要"证据"而不是"自动签到"：
 *   自动签到一旦误判（在隔壁教室、在地铁上），错的不是显示而是**分数**，
 *   要人工回滚。所以证据只做两件事：
 *     ① 置信度足够高时，给用户一个「检测到你在教室，一键签到」的提示
 *     ② 记录与实际签到矛盾时（签了但证据显示在别处）标为待复核
 *
 * 采集只覆盖**签到窗口内**（`openFrom` 到 `checkoutEnd`）。
 * 不在窗口内不采、不传、不留 —— 这是"证据"与"监视"的分界线，
 * 也是这功能能被 31 个同学接受的前提。
 */

import { z } from 'zod';

/**
 * 活动 id：1–19 位数字且不超过 PostgreSQL BIGINT 上界（>0）。
 * 与 API 的 parseActivityId / bigId 同口径；Zod v3 的 refine 在前置 regex 失败后仍会执行，
 * 所以先判格式再 BigInt，避免非法字符串抛 SyntaxError 变 500。
 */
const presenceIdRe = /^\d{1,19}$/;
const pgIdSchema = z
  .string()
  .regex(presenceIdRe, 'activityId 必须是 1–19 位数字')
  .refine(
    (value) => !presenceIdRe.test(value) || (BigInt(value) >= 1n && BigInt(value) <= 9223372036854775807n),
    'activityId 超出数据库范围',
  );

/* -------------------------------------------------------------------------- */
/* 采集窗口                                                                    */
/* -------------------------------------------------------------------------- */

export interface PresenceWindow {
  activityId: string;
  title: string;
  /** in = 签到窗口，out = 签退窗口 */
  windowKind: 'in' | 'out';
  /** 建议开始采集（= 窗口开启前 1 分钟，留出首次扫描的预热时间） */
  collectFrom: string;
  /** 必须停止采集（= 窗口关闭） */
  collectUntil: string;
  /** 教室 WiFi 指纹（BSSID 列表，小写冒号格式） */
  wifiBssids: string[];
  /** 教室 BLE 信标（MAC 列表，小写冒号格式） */
  bleMacs: string[];
  /** 围栏（用于 GPS 距离判定）；没有围栏时为 null */
  fence: { lat: number; lng: number; radiusM: number } | null;
  /** 采样间隔建议（秒）。服务端给，客户端不可自行加快 */
  sampleIntervalSec: number;
  /**
   * 环境指纹的哈希盐（按活动生成）。
   *
   * 客户端上报的 BSSID / BLE MAC 一律先 `sha256(salt|mac)` 再截断，
   * 服务端不存原始地址。盐按活动派生，所以：
   *   · 同一场活动内，哈希可比 → 能算"同场共识"
   *   · 跨活动不可比 → 拼不出某个人长期的行动轨迹
   *
   * 这是这个功能能被同学接受的前提，也是"证据"与"监视"的分界线。
   */
  envSalt: string;
}

export interface PresenceWindowsResponse {
  serverTime: string;
  windows: PresenceWindow[];
}

/* -------------------------------------------------------------------------- */
/* 上报                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 一次聚合上报。
 *
 * **不传原始样本** —— 只传"这个窗口里我看到了什么"的摘要。
 * 手机端自己聚合（见 `PresenceAggregator`），服务端只做判定。
 */
export const presenceReportSchema = z.object({
  activityId: pgIdSchema,
  windowKind: z.enum(['in', 'out']),
  /** 采集区间 */
  firstSeenAt: z.string().datetime({ offset: true }),
  lastSeenAt: z.string().datetime({ offset: true }),
  sampleCount: z.coerce.number().int().min(0).max(10_000),

  /** 教室 WiFi 指纹命中次数（≥1 次即可视为"在场"的强信号） */
  wifiHits: z.coerce.number().int().min(0).max(10_000),
  /** 采样中累计看到的 AP 条数（用于算命中率） */
  wifiTotal: z.coerce.number().int().min(0).max(100_000),
  /** 命中的 BSSID（最多 8 个，仅供排障） */
  wifiMatched: z.array(z.string().max(32)).max(8).optional(),

  /** BLE 信标命中次数与最强 RSSI（-30 很近，-90 很远） */
  bleHits: z.coerce.number().int().min(0).max(10_000),
  bleBestRssi: z.coerce.number().int().min(-127).max(20).optional(),

  /** GPS：本窗口内离围栏圆心最近的一次（米） */
  bestDistM: z.coerce.number().int().min(0).max(100_000).optional(),
  gpsCount: z.coerce.number().int().min(0).max(10_000),

  deviceId: z.string().max(64).optional(),
});

export type PresenceReport = z.infer<typeof presenceReportSchema>;

export interface PresenceAck {
  ok: true;
  /** 服务端算出的置信度（0-100），客户端据此决定要不要提示"一键签到" */
  confidence: number;
  /** 是否达到"可以提示用户"的阈值 */
  suggestCheckin: boolean;
  /** 给用户看的一句话，如「检测到你在教室（WiFi 匹配 12 次）」 */
  hint: string;
}

/* -------------------------------------------------------------------------- */
/* 环境指纹（静默采集，用于事后反推教室特征）                                     */
/* -------------------------------------------------------------------------- */

/** 一条信号：`b` = 加盐哈希后的标识，`r` = RSSI（dBm，越接近 0 越强） */
export const envSignalSchema = z.object({
  b: z.string().min(4).max(64),
  r: z.coerce.number().int().min(-127).max(20),
});
export type EnvSignal = z.infer<typeof envSignalSchema>;

/**
 * 一次环境快照。
 *
 * ## 只采"打了卡的那一瞬间"
 *
 * 不做连续采集。签到/签退成功时抓一次，够用来判断"你和同场其他人
 * 是不是在同一个地方"，而不构成轨迹。这与 `presenceReport`（窗口内
 * 连续采样）是两条独立链路，后者只在配了教室指纹时才有意义。
 *
 * ## 为什么只留前 N 个
 *
 * 原始扫描结果可能有 30–60 个 AP。全部上传既没必要也更容易被用来
 * 反推位置。按 RSSI 取最强的 16 个已经足够刻画"这个房间"。
 */
export const envSampleSchema = z.object({
  activityId: pgIdSchema,
  windowKind: z.enum(['in', 'out']),
  capturedAt: z.string().datetime({ offset: true }),

  /** WiFi：按 RSSI 降序，最多 16 条 */
  wifi: z.array(envSignalSchema).max(16).default([]),
  /** BLE：按 RSSI 降序，最多 8 条 */
  ble: z.array(envSignalSchema).max(8).default([]),

  /** GPS（室内常拿不到，拿不到就不传） */
  gps: z
    .object({
      lat: z.coerce.number().min(-90).max(90),
      lng: z.coerce.number().min(-180).max(180),
      /** 精度半径（米） */
      acc: z.coerce.number().min(0).max(100_000).optional(),
    })
    .nullable()
    .optional(),

  deviceId: z.string().max(64).optional(),
  /** 采集端版本，方便以后改算法时区分数据 */
  v: z.coerce.number().int().min(1).max(20).default(1),
});
export type EnvSample = z.infer<typeof envSampleSchema>;

/* -------------------------------------------------------------------------- */
/* 状态查询（签到页用）                                                         */
/* -------------------------------------------------------------------------- */

export interface PresenceStatus {
  activityId: string;
  windowKind: 'in' | 'out';
  confidence: number;
  suggestCheckin: boolean;
  hint: string;
  /** 哪几路信号出的力，给班委复核时看 */
  signals: {
    wifi?: { hits: number; total: number; ratio: number };
    ble?: { hits: number; bestRssi: number | null };
    gps?: { bestDistM: number | null; samples: number };
  };
  lastSeenAt: string | null;
  sampleCount: number;
}

/* -------------------------------------------------------------------------- */
/* 策略里的配置                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * 存在 `activity.checkinPolicy.presence` 里（Json 列，不占迁移）。
 *
 * 为什么放策略而不是单开一张表：它是**每个活动**的属性，
 * 与 `fence` / `windowMin` 同级。单开表会让"读一次策略"变成两次查询。
 */
export const presenceConfigSchema = z.object({
  /** 教室 WiFi 指纹（BSSID）。空数组 = 不用 WiFi 判定 */
  wifiBssids: z.array(z.string().max(32)).max(16).optional(),
  /** 教室 BLE 信标 MAC。空数组 = 不用 BLE 判定 */
  bleMacs: z.array(z.string().max(32)).max(8).optional(),
  /**
   * 采样间隔（秒）。默认 30 —— 正好卡在 Android 前台 WiFi 扫描的
   * 节流上限（2 分钟 4 次）上，再快也扫不到。
   */
  sampleIntervalSec: z.coerce.number().int().min(15).max(300).optional().default(30),
  /** 置信度达到多少才提示"一键签到"。默认 70 */
  suggestThreshold: z.coerce.number().int().min(0).max(100).optional().default(70),
});

export type PresenceConfig = z.infer<typeof presenceConfigSchema>;

/** 默认配置（活动没配 presence 时用它，等价于"只采 GPS"） */
export const PRESENCE_DEFAULTS: PresenceConfig = {
  sampleIntervalSec: 30,
  suggestThreshold: 70,
};
