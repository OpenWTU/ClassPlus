import { z } from 'zod';

// ===========================================================================
// 角色口径（唯一权威定义，前后端共用）
//
// 与旧站的关系：legacy `admin/committee/student` → identity `admin/officer/member/guest`
//            → 对外 `class_admin/class_officer/student/guest`
// 新系统只保留两段（identity 落库值 + 对外名），legacy 段仅用于 ETL 导入时归一。
// ===========================================================================

export const IDENTITY_ROLES = ['admin', 'officer', 'member', 'guest'] as const;
export type IdentityRole = (typeof IDENTITY_ROLES)[number];

export const EXTERNAL_MEMBER_ROLES = ['class_admin', 'class_officer', 'student', 'guest'] as const;
export type ExternalMemberRole = (typeof EXTERNAL_MEMBER_ROLES)[number];

export const GRANT_ROLES = [
  'cross_class_admin',
  'platform_admin',
  'super_admin',
  'site_admin',
  'college_admin',
] as const;
export type GrantRoleName = (typeof GRANT_ROLES)[number];

/** legacy 段 → identity 段（ETL 与兼容导入用） */
export const LEGACY_TO_IDENTITY: Record<string, IdentityRole> = {
  admin: 'admin',
  committee: 'officer',
  officer: 'officer',
  student: 'member',
  member: 'member',
  guest: 'guest',
};

export const IDENTITY_TO_EXTERNAL: Record<IdentityRole, ExternalMemberRole> = {
  admin: 'class_admin',
  officer: 'class_officer',
  member: 'student',
  guest: 'guest',
};

export const MANAGE_ROLES: readonly string[] = ['class_admin', 'cross_class_admin', 'platform_admin', 'super_admin'];
/** 身份切换可选档位（只能往下切） */
export const VIEW_AS_ROLES: readonly string[] = ['class_admin', 'class_officer', 'student', 'guest'];
export const PLATFORM_ROLES: readonly string[] = ['platform_admin', 'super_admin'];
/** 能写「班务」空间：班委 + 平台管理员 */
export const WRITE_ROLES: readonly string[] = ['class_admin', 'class_officer', 'platform_admin'];

export function normalizeRole(raw: string): ExternalMemberRole {
  const r = (raw || '').trim().toLowerCase();
  if ((EXTERNAL_MEMBER_ROLES as readonly string[]).includes(r)) return r as ExternalMemberRole;
  const ident = LEGACY_TO_IDENTITY[r];
  return ident ? IDENTITY_TO_EXTERNAL[ident] : 'student';
}

/**
 * 角色秩。表里同时包含**成员角色**和**平台角色**。
 *
 * 注意不能先 normalizeRole 再查表：`normalizeRole` 只认 EXTERNAL_MEMBER_ROLES
 * （class_admin / class_officer / student / guest），把 cross_class_admin、
 * platform_admin、super_admin 统统降级成 student —— 于是 roleRank('platform_admin')
 * 会返回 1 而不是 5，任何「按秩比较」的地方都会算错（身份切换的升降判断就栽在这）。
 */
export function roleRank(role: string): number {
  const map: Record<string, number> = {
    guest: 0,
    student: 1,
    class_officer: 2,
    class_admin: 3,
    cross_class_admin: 4,
    platform_admin: 5,
    super_admin: 6,
  };
  const raw = (role || '').trim().toLowerCase();
  if (map[raw] !== undefined) return map[raw];
  return map[normalizeRole(raw)] ?? 1;
}

// ===========================================================================
// 通用
// ===========================================================================

export const SNO_RE = /^[A-Za-z0-9]{2,32}$/;
export const CLASS_CODE_RE = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * PostgreSQL BIGINT 主键（字符串形式）。`\d{1,19}` 里仍有超过 2^63-1 的值，
 * 直接交给 Prisma 会变成 500；边界校验放在共享 schema 里统一拦截。
 */
const pgBigintRe = /^\d{1,19}$/;
const pgBigintIdSchema = z
  .string()
  .regex(pgBigintRe, 'ID 必须是 1–19 位数字')
  // Zod 的 refine 在前置 regex 失败后仍会执行；不先判格式，BigInt('abc') 会直接抛异常。
  .refine((value) => !pgBigintRe.test(value) || BigInt(value) <= 9223372036854775807n, 'ID 超出数据库范围');

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(200).default(20),
  q: z.string().trim().max(64).optional(),
});
export type Pagination = z.infer<typeof paginationSchema>;

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  size: number;
}

// ===========================================================================
// 认证
// ===========================================================================

export const loginSchema = z.object({
  sno: z.string().regex(SNO_RE, '学号格式不正确'),
  password: z.string().min(6).max(128),
  /** 浏览器级指纹（deviceId()）：salt + UA + canvas */
  deviceId: z.string().regex(/^[a-f0-9]{16,64}$/).optional(),
  /** 设备级指纹（deviceKey()）：只看硬件与系统，换浏览器不变 */
  deviceKey: z.string().regex(/^[a-f0-9]{16,64}$/).optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const changePasswordSchema = z.object({
  oldPassword: z.string().min(6).max(128),
  newPassword: z.string().min(8).max(128),
  /**
   * 当前会话的 refreshToken（可选）。
   *
   * 改密码时服务端会吊销其它设备的会话（丢手机后的第一道自救）。
   * 把这个带上就只保留当前这条 —— 否则用户改完密码自己被踢了，
   * 看起来像"改密码把账号弄坏了"。
   */
  refreshToken: z.string().max(200).optional(),
});

export interface SessionUser {
  id: string;
  sno: string;
  name: string;
  status: 'active' | 'suspended' | 'left';
  mustChangePassword: boolean;
}

export interface WorkspaceItem {
  slug: string;
  name: string;
  code: string;
  role: ExternalMemberRole;
  duty: string | null;
  /** 班长及以上：成员增删改、任命班委 */
  canManage: boolean;
  /** 班委及以上：活动/签到/积分/文件等内容操作 */
  canOfficer: boolean;
  /**
   * 该工作区**真实**拥有的最高角色。身份切换只能降不能升，
   * 前端据此决定「可切换到哪些身份」。
   */
  realRole?: ExternalMemberRole;
}

export interface AuthContext {
  /**
   * 本次请求是否处于「身份降权预览」态。
   * 有值时，`@RequireRole` 必须只按这个工作区的角色判定 —— 否则平台管理员的
   * 其余工作区仍是高角色，全局取最大值会让降权形同虚设。
   */
  viewAsApplied?: { slug: string; role: string };
  user: SessionUser;
  workspaces: WorkspaceItem[];
  platform: boolean;
  grants: { role: GrantRoleName; scopeType: string; scopeId: string }[];
}

// ===========================================================================
// 活动
// ===========================================================================

export const ACTIVITY_TYPES = ['course', 'selfstudy', 'event'] as const;
export const ACTIVITY_STATUSES = ['draft', 'open', 'paused', 'closed', 'cancelled', 'archived'] as const;

export const checkinPolicySchema = z.object({
  windowMin: z.number().int().min(1).max(600).default(15),
  methods: z.array(z.enum(['qr', 'manual', 'location'])).default(['qr']),
  allowCheckout: z.boolean().default(false),
  enforceRoster: z.boolean().default(true),
  fence: z
    .object({ lat: z.number(), lng: z.number(), radius: z.number().int().min(20).max(5000) })
    .optional(),
});
export type CheckinPolicy = z.infer<typeof checkinPolicySchema>;

/**
 * 开了「定位」就必须有围栏 —— 在服务层强制，不写进 zod。
 *
 * 没有围栏的定位签到等于「在哪儿都能签」：学生躺宿舍也能签，班委看不出来，
 * 事后也查不出。原来只有手动新建的弹窗做了这个校验，
 * 一键发布（TodayCoursesBar）绕过去了。
 *
 * 放在这里而不是 schema 的 `.refine()`：加了 refine 会让
 * `checkinPolicySchema` 变成 ZodEffects，失去 `.partial()`，
 * activity.dto 的更新 schema 会直接编译不过。
 */
export function assertLocationNeedsFence(policy: { methods: string[]; fence?: unknown }): void {
  if (policy.methods.includes('location') && !policy.fence) {
    throw new Error('启用「定位」签到必须设置签到范围（围栏）');
  }
}

export const scorePolicySchema = z.object({
  category: z.enum(['course', 'selfstudy', 'event']).default('course'),
  /**
   * 三个分值字段都**不给 static default**：默认值取决于 category，
   * 必须由 `resolveScorePolicy()` 按类别补齐。
   * 早期版本这里有 `.default(0)`，结果创建活动时就把 0 写进了 scorePolicy JSON，
   * 读端再也分不清「用户填了 0」和「没填」，自习的 +3 / 迟到 +1 永远不生效。
   */
  eventPoints: z.number().int().min(0).max(100).optional(),
  countAbsent: z.boolean().default(true),
  countLate: z.boolean().default(true),
  countEarly: z.boolean().default(true),
  absentPenalty: z.number().int().min(0).max(100).optional(),
  /** 迟到/早退的分值。**允许为负表示加分**：自习迟到 +1 → latePenalty = -1。 */
  latePenalty: z.number().int().min(-100).max(100).optional(),
  /** 缺签退扣分（有签到、活动允许签退、但没签退）。0 表示不扣。 */
  missingOutPenalty: z.number().int().min(0).max(100).optional(),
});

/**
 * 各类别的默认计分规则（业务口径 2026-12-05）。
 *
 * - 课程 `course`    ：到场 0 分 · 迟到/早退 −10 · 缺勤 −20
 * - 自习 `selfstudy` ：签到 +3 分 · 迟到/早退 +1 · 不签到/不签退不扣（0）
 * - 活动 `event`     ：签到 +eventPoints（自定义加分）· 迟到/早退 −10 · 不签到/不签退不扣（0）
 *
 * `latePenalty` 语义是「扣多少」，负值表示加分（自习 +1 即 latePenalty=-1，
 * 最终 delta = -latePenalty = +1）。`absentPenalty=0` 表示缺勤不扣分。
 *
 * 这份表是**唯一来源**：写入时用它落库（`resolveScorePolicy`），
 * 读端（settle.service）同一份取值，不会出现「存的 0 被当成用户设定」。
 */
export const SCORE_DEFAULTS = {
  course: { eventPoints: 0, latePenalty: 10, absentPenalty: 20, missingOutPenalty: 10 },
  selfstudy: { eventPoints: 3, latePenalty: -1, absentPenalty: 0, missingOutPenalty: 0 },
  event: { eventPoints: 0, latePenalty: 10, absentPenalty: 0, missingOutPenalty: 0 },
} as const;

/**
 * 活动 / 自习是鼓励参与性质：没签到（缺勤）或没签退（缺签退）都不扣分。
 * 即使历史活动的 scorePolicy JSON 里还存着旧扣分值（20/10），读取和结算也一律按 0。
 */
export const NO_PENALTY_CATEGORIES: readonly ScoreCategory[] = ['event', 'selfstudy'];

/**
 * 多异常项的减免：一个人同时命中两项扣分（如「迟到 + 缺签退」）时，
 * 第二项起每项只额外扣 5 分，而不是全额。
 * 例：迟到 10 + 缺签退 10 → 实扣 15（10 + 10 - 5）。
 */
export const MULTI_PENALTY_DISCOUNT = 5;

export type ScoreCategory = keyof typeof SCORE_DEFAULTS;

/** 已补齐默认值的计分策略：三个分值一定是 number */
export type ResolvedScorePolicy = {
  category: ScoreCategory;
  eventPoints: number;
  countAbsent: boolean;
  countLate: boolean;
  countEarly: boolean;
  absentPenalty: number;
  latePenalty: number;
  missingOutPenalty: number;
};

export type ScorePolicy = ResolvedScorePolicy;

/**
 * 把任意输入解析成「完整」的计分策略：显式值优先，缺失的字段落到该 category 的默认值。
 * **写入和读取都必须走它**，否则默认值就形同虚设。
 */
export function resolveScorePolicy(raw: unknown): ResolvedScorePolicy {
  const input: Record<string, unknown> =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  /**
   * 逐字段解析，不能因为某一个字段越界就整份回退成 course 默认值：
   * 那样一个历史脏字段会连带把 category 和其余有效配置一起改掉。
   * 类别本身有效时，其余字段的缺失/非法只回落到该类别自己的默认值。
   */
  const pick = <T>(schema: z.ZodTypeAny, value: unknown, fallback: T): T => {
    const parsed = schema.safeParse(value);
    return parsed.success ? (parsed.data as T) : fallback;
  };
  const shape = scorePolicySchema.shape;
  const category = pick<ScoreCategory>(shape.category, input.category, 'course');
  const d = SCORE_DEFAULTS[category];
  const amount = (schema: z.ZodTypeAny, value: unknown, fallback: number) =>
    pick<number | undefined>(schema, value, undefined) ?? fallback;
  return {
    category,
    eventPoints: amount(shape.eventPoints, input.eventPoints, d.eventPoints),
    countAbsent: pick(shape.countAbsent, input.countAbsent, true),
    countLate: pick(shape.countLate, input.countLate, true),
    countEarly: pick(shape.countEarly, input.countEarly, true),
    absentPenalty:
      category === 'event' || category === 'selfstudy'
        ? 0
        : amount(shape.absentPenalty, input.absentPenalty, d.absentPenalty),
    latePenalty: amount(shape.latePenalty, input.latePenalty, d.latePenalty),
    missingOutPenalty:
      category === 'event' || category === 'selfstudy'
        ? 0
        : amount(shape.missingOutPenalty, input.missingOutPenalty, d.missingOutPenalty),
  };
}

export const SIGNUP_MODES = ['M1', 'M2', 'M3', 'M4', 'M5'] as const;
export const REGISTRATION_STATUSES = ['pending', 'confirmed', 'waitlist', 'rejected', 'cancelled'] as const;

export const createGroupSchema = z.object({
  name: z.string().trim().min(1).max(64),
  description: z.string().max(255).optional(),
  capacity: z.number().int().min(0).max(10000),
  mode: z.enum(SIGNUP_MODES).default('M1'),
  perUserLimit: z.number().int().min(1).max(10).default(1),
  allowWaitlist: z.boolean().default(true),
  mutexKey: z.string().max(32).default(''),
  sortOrder: z.number().int().default(0),
});
export type CreateGroupInput = z.infer<typeof createGroupSchema>;

export const createActivitySchema = z.object({
  title: z.string().trim().min(1).max(128),
  classCode: z.string().regex(CLASS_CODE_RE),
  type: z.enum(ACTIVITY_TYPES).default('event'),
  description: z.string().max(2000).optional(),
  startAt: z.coerce.date(),
  endAt: z.coerce.date(),
  checkinPolicy: checkinPolicySchema.partial().optional(),
  scorePolicy: scorePolicySchema.partial().optional(),
  code: z.string().max(40).optional(),
  /**
   * 活动用途：true=签到活动（默认），false=**纯报名活动**。
   */
  checkinEnabled: z.boolean().optional(),
  /** 报名活动：同一人在此活动最多报几个组别（0 表示不限，默认 2） */
  signupMaxGroups: z.number().int().min(0).max(50).optional(),
  /** 纯报名活动创建后是否立即发布为 open（默认 false 落 draft；带初始组别时可一步发布） */
  publishNow: z.boolean().optional(),
  /** 创建活动时可选同步创建的初始报名组别（同一事务原子写入） */
  groups: z.array(createGroupSchema).max(50).optional(),
});
export type CreateActivityInput = z.infer<typeof createActivitySchema>;

export const duplicateActivitySchema = z
  .object({
    /** 复制活动时是否连同报名组别配置一起复制（不含报名记录），默认 true */
    copyGroups: z.boolean().optional(),
  })
  // 复制接口允许空请求体（旧版 WebView / 签到详情页复制活动不带 body）
  .default({});
export type DuplicateActivityInput = z.infer<typeof duplicateActivitySchema>;

export const updateActivityStatusSchema = z.object({
  status: z.enum(ACTIVITY_STATUSES),
});

// ===========================================================================
// 签到
// ===========================================================================

export const CHECKIN_STATUSES = ['present', 'late', 'early', 'absent', 'leave'] as const;

export const checkinSchema = z.object({
  token: z.string().min(4).max(64).optional(),
  sno: z.string().regex(SNO_RE).optional(), // 班委代签
  deviceHash: z.string().max(64).optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  direction: z.enum(['in', 'out']).default('in'),
});
export type CheckinInput = z.infer<typeof checkinSchema>;

export const manualMarkSchema = z.object({
  sno: z.string().regex(SNO_RE),
  status: z.enum(CHECKIN_STATUSES),
  /**
   * 代签方向：`in` 签到（默认）、`out` 签退。
   *
   * 原来只有签到 —— 班委在手机上也代不了签退，漏签退的人只能等学生自己补。
   */
  direction: z.enum(['in', 'out']).default('in'),
  remark: z.string().max(200).optional(),
});

// ===========================================================================
// 报名
// ===========================================================================

export const registerSchema = z.object({
  groupId: z.string(),
  phone: z.string().max(20).optional(),
  remark: z.string().max(255).optional(),
  extra: z.record(z.string()).optional(),
  sno: z.string().regex(SNO_RE).optional(), // 后台代报
});

// ===========================================================================
// 积分 / 请假
// ===========================================================================

export const manualScoreSchema = z.object({
  sno: z.string().regex(SNO_RE),
  delta: z.number().int().min(-100).max(100),
  category: z.string().min(1).max(24),
  reason: z.string().min(1).max(255),
});

export const createLeaveSchema = z
  .object({
    /**
     * 按活动请假（2026-12-06 起的主路径）：勾选几个未开始的签到，就请几次假。
     * 一次最多 20 个，够覆盖一周的课。
     */
    activityIds: z.array(pgBigintIdSchema).max(20).optional(),
    /** 班委批量请假时指定对象（学号）；不传就是给自己请 */
    snos: z.array(z.string().regex(SNO_RE)).max(60).optional(),
    /** 旧的时间段请假（不传 activityIds 时使用；历史数据与兼容入口） */
    startAt: z.coerce.date().optional(),
    endAt: z.coerce.date().optional(),
    reason: z.string().trim().min(2).max(500),
  })
  .refine((v) => (v.activityIds && v.activityIds.length > 0) || (v.startAt && v.endAt), {
    message: '请选择要请假的活动，或填写时间段',
    path: ['activityIds'],
  })
  .refine((v) => !v.startAt || !v.endAt || v.endAt.getTime() >= v.startAt.getTime(), {
    message: '结束时间早于开始时间',
    path: ['endAt'],
  });

export const leaveActionSchema = z.object({
  action: z.enum(['approve', 'reject', 'cancel']),
  note: z.string().max(255).optional(),
});

// ===========================================================================
// 文件
// ===========================================================================

export const FILE_SPACES = ['admin', 'public', 'personal'] as const;
export type FileSpace = (typeof FILE_SPACES)[number];

export const initUploadSchema = z.object({
  classCode: z.string().regex(CLASS_CODE_RE),
  space: z.enum(FILE_SPACES),
  path: z.string().min(1).max(512),
  size: z.number().int().min(0),
  chunkSize: z.number().int().min(256 * 1024).max(16 * 1024 * 1024).default(4 * 1024 * 1024),
});

// ===========================================================================
// 统一响应形状
// ===========================================================================

export interface ApiError {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
}

export function ok<T>(data: T) {
  return { ok: true as const, data };
}

export * from './app';

export * from './presence';

export * from './device-print';

export * from './realtime';

export * from './labels';
