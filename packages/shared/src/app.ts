/**
 * App 客户端契约（Android 壳 / iOS PWA / 桌面浏览器共用）
 * ---------------------------------------------------------------------------
 * 契约全文见 `docs/mobile/03-platform.md`。
 *
 * 这个文件只放**形状**（zod schema + 类型），不放逻辑 ——
 * 服务端与网页端都要 import 它，任何一端改形状必须两端同步。
 */

import { z } from 'zod';

/**
 * 契约版本号。
 *
 * 什么时候 +1：**删字段或改字段类型**时。
 * 只加字段不用改 —— 老客户端不认识新字段会直接忽略，这是安全的。
 *
 * 服务端在 426 闸门里用它做最后一道拦截：
 * `X-App-Api` 低于 `APP_API_MIN` 的请求直接拒，免得老客户端拿到
 * 它看不懂的响应后静默错乱（比"提示更新"更糟）。
 */
export const APP_API_VERSION = 1;

/** 服务端接受的最低契约版本 */
export const APP_API_MIN = 1;

/* -------------------------------------------------------------------------- */
/* 增量通知                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * `GET /api/notices/pending` 的查询参数。
 *
 * `since` 用字符串而不是 number：notice id 是 BigInt，超过 2^53 会精度丢失。
 * 客户端从 `cursor.maxId`（字符串）原样回传即可。
 */
const sinceIdRe = /^\d{1,19}$/;

export const pendingNoticesQuerySchema = z.object({
  /** 上次看到的最大 id；缺省 / '0' = 首次初始化 */
  since: z
    .string()
    .regex(sinceIdRe, 'since 必须是 1–19 位数字')
    // 格式不合法时 refine 仍会执行，先守住格式再 BigInt，避免异常变成 500。
    .refine((value) => !sinceIdRe.test(value) || BigInt(value) <= 9223372036854775807n, 'since 超出数据库范围')
    .optional()
    .default('0'),
  classCode: z.string().min(1).max(32).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional().default(5),
});

export type PendingNoticesQuery = z.infer<typeof pendingNoticesQuerySchema>;

/** 一条增量通知的摘要（**不含正文全文**，只给前 80 字） */
export interface PendingNoticeItem {
  id: string;
  classCode: string;
  title: string;
  /** 正文摘要，空白已折叠，最多 80 字 */
  body: string;
  category: string;
  pinned: boolean;
  /** 点通知后该去的页面路由，如 `/notices` */
  link: string;
  publishedAt: string;
}

export interface PendingNoticesResponse {
  /** 服务端当前时间（ISO）。倒计时、时钟纠偏以它为准，不信客户端时钟 */
  serverTime: string;
  cursor: {
    /** 本次请求带的 since（回显，便于客户端排查） */
    since: string;
    /** 当前 scope 内最大 id —— 客户端存这个作为下次 since */
    maxId: string;
    /**
     * 是否已初始化。
     * `false` 表示本次是首装（since 为 0）：`count`/`items` 都是空的，
     * 客户端**不要**弹通知，只把 `maxId` 存下来。旧壳在首装时把最后一条
     * 历史通知弹出来，是 bug。
     */
    primed: boolean;
  };
  /** 严格大于 since 的新通知**总数**（可能远多于 items.length） */
  count: number;
  /** 未读总数（全部 scope），给 App 改角标用 */
  unreadTotal: number;
  /** 最新 `limit` 条 */
  items: PendingNoticeItem[];
}

/* -------------------------------------------------------------------------- */
/* 原生独立会话                                                                */
/* -------------------------------------------------------------------------- */

/**
 * `POST /api/auth/app-session` 的响应。
 *
 * 为什么 App 要单独一条会话：ClassPlus 的 refresh 是**严格轮换**的
 * （每次 refresh 都作废旧 token）。原生后台若与网页共用同一条 refresh 链，
 * 谁先刷新谁就把另一方踢死 —— 表现是"网页突然要重新登录"或"App 收不到通知"。
 *
 * 所以网页把 accessToken 交给原生，原生换一条独立会话自己轮换。
 */
export interface AppSessionResponse {
  accessToken: string;
  refreshToken: string;
  /** access 有效期（秒） */
  expiresIn: number;
  /** refresh 有效期（秒） */
  refreshExpiresIn: number;
}

export const appSessionBodySchema = z.object({
  /** android | ios | web */
  platform: z.enum(['android', 'ios', 'web']).default('android'),
  /** 设备指纹（Android 用 ANDROID_ID，Web 用 lib/device.ts 的 deviceId） */
  deviceId: z.string().min(4).max(64),
  /** App 版本号（用于灰度与最低版本判定） */
  appVersionCode: z.coerce.number().int().min(0).max(2_000_000).default(0),
});

export type AppSessionBody = z.infer<typeof appSessionBodySchema>;

/* -------------------------------------------------------------------------- */
/* 遥控开关                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * `GET /api/app/config` —— 服务端的遥控开关。
 *
 * 存在的意义：**出事故时不用发版就能关掉某个能力**。
 * 典型场景：P1 上了裸 WebSocket 后发现某机型上电量异常，
 * 把 `wsEnabled` 改成 false，所有 App 下次拉配置就退回轮询。
 *
 * 这些都是"开关"不是"配置"，所以全部给保守默认值 ——
 * 接口挂了/字段缺失时，客户端应当按**最省电、最不容易出事**的那一档行为。
 */
export interface AppConfigResponse {
  /** 实时通知通道开关（false = 只用轮询） */
  wsEnabled: boolean;
  /** 轮询间隔（分钟）。服务端可以调大以省电 */
  pollIntervalMin: number;
  /** 是否允许 App 内更新（发版出问题时可临时关掉） */
  updateEnabled: boolean;
  /** 最低支持的 App 版本号；低于它客户端应提示强制更新 */
  minSupportedVersionCode: number;
  /** 原生下载通道开关（关掉则前端退回直链） */
  nativeDownloadEnabled: boolean;
  /** 服务端时间（客户端据此纠偏） */
  serverTime: string;
}

/* -------------------------------------------------------------------------- */
/* 版本清单                                                                    */
/* -------------------------------------------------------------------------- */

export const latestReleaseQuerySchema = z.object({
  platform: z.enum(['android', 'ios']).optional().default('android'),
  versionCode: z.coerce.number().int().min(0).optional().default(0),
});

export type LatestReleaseQuery = z.infer<typeof latestReleaseQuerySchema>;

export interface AppReleaseResponse {
  /** 有没有比 `versionCode` 更新的版本 */
  available: boolean;
  /** 最新版本的元信息（`available=false` 时也返回，便于客户端展示"已是最新"） */
  latest: {
    versionCode: number;
    versionName: string;
    apkUrl: string;
    sizeBytes: number;
    sha256: string;
    certSha256: string;
    changelog: string | null;
    force: boolean;
  } | null;
  /** 客户端要不要强更（`force` 或 低于最低支持版本） */
  mustUpdate: boolean;
  /** 给用户看的一句话（强更时说清原因） */
  message: string | null;
}

/* -------------------------------------------------------------------------- */
/* 日志上报                                                                    */
/* -------------------------------------------------------------------------- */

export const APP_LOG_KINDS = [
  'crash',
  'js_error',
  'network',
  'white_screen',
  'bridge_bad_json',
  'host_detect_failed',
  /**
   * 设备能否真正弹出通知（权限 + 通知开关）。
   *
   * 为什么要上报：`canNotify` 为 false 时客户端是**静默 return**，
   * 用户只会说"没收到通知"，而服务端完全看不到设备的通知状态 ——
   * 只能远程猜。这条日志让"这台手机的通知关了"变成可查的事实。
   * 只在状态**变化**时上报，不重复刷。
   */
  'notify_state',
] as const;

export type AppLogKind = (typeof APP_LOG_KINDS)[number];

/**
 * 单条日志。
 *
 * 刻意限制得非常紧（`message` ≤ 500、`detail` 不收超长字符串）：
 * 这是"最小可观测性"，不是 APM。31 人的班不需要更细的东西，
 * 而每多存一列就多一份清理和维护成本。
 */
export const appLogEntrySchema = z.object({
  kind: z.enum(APP_LOG_KINDS),
  message: z.string().min(1).max(500),
  /** 附加信息；服务端会截断超大对象 */
  detail: z.record(z.unknown()).optional(),
  appVersionCode: z.coerce.number().int().min(0).max(2_000_000).optional().default(0),
  hostKind: z.string().max(24).optional(),
  deviceId: z.string().max(64).optional(),
});

export type AppLogEntry = z.infer<typeof appLogEntrySchema>;

/** `POST /api/app/log` —— 支持单条或批量（最多 20 条，超出拒绝） */
export const appLogBatchSchema = z.union([
  appLogEntrySchema,
  z.object({ entries: z.array(appLogEntrySchema).min(1).max(20) }),
]);

export type AppLogBatch = z.infer<typeof appLogBatchSchema>;

/* -------------------------------------------------------------------------- */
/* 设备注册（Web Push 订阅）                                                    */
/* -------------------------------------------------------------------------- */

export const pushSubscribeSchema = z.object({
  deviceId: z.string().min(4).max(64),
  endpoint: z.string().url().max(2000),
  keys: z.object({
    p256dh: z.string().min(10).max(255),
    auth: z.string().min(10).max(255),
  }),
});

export type PushSubscribeBody = z.infer<typeof pushSubscribeSchema>;

/* -------------------------------------------------------------------------- */
/* 客户端版本头                                                                */
/* -------------------------------------------------------------------------- */

/**
 * 客户端在每个请求上带的版本头。
 *
 * 为什么放 header 而不是 query：query 会进日志和 Referer，
 * 而这里没有任何需要人读的信息 —— 它是给中间件用的。
 *
 * **UA 里不许带版本号**：`lib/device.ts` 的 `deviceId` 把 UA 哈希进去了，
 * 版号进 UA 等于每次升级都换 deviceId → 设备风控天天误报"新设备"。
 */
export const APP_VERSION_HEADER = 'x-app-version-code';
export const APP_API_HEADER = 'x-app-api';
export const APP_CLIENT_HEADER = 'x-client';
