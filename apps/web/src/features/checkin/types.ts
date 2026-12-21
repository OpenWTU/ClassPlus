/**
 * 签到域的前端类型 —— 逐字段对齐 `apps/api/src/modules/activity/activity.mapper.ts`
 * 与 `activity.service.ts` / `checkin.service.ts` 的真实返回，而不是 docs 里的旧契约。
 *
 * 与契约的差异（后端为准）：
 *  - 活动多了 `code` / `createdBy` / `createdAt` / `updatedAt` / `checkinCount` / `totalMembers`；
 *  - 学生侧 `policy.passcode` 被服务端打掉（`serializeActivity` 里 privileged=false）；
 *  - 自助签到返回 `duplicated` 与 `risks`；
 *  - 明细行是「应到名单全量」，未签到补 `placeholder: true` 的 absent 行。
 */

import type { CheckinPolicy, ScorePolicy } from '@classplus/shared';

export type ActivityType = 'course' | 'selfstudy' | 'event';
export type ActivityStatus = 'draft' | 'open' | 'paused' | 'closed' | 'cancelled' | 'archived';
export type CheckinStatus = 'present' | 'late' | 'early' | 'absent' | 'leave';
export type CheckinMethod = 'qr' | 'passcode' | 'manual' | 'location' | 'import';
export type CheckinDirection = 'in' | 'out';

/**
 * 相位 —— 服务端统一推导（契约 §1），前端只做展示与按钮形态。
 * `before < checkin < late < checkout < ended`；`checkout` 需要 `allowCheckout`。
 */
export type CheckinPhase = 'before' | 'checkin' | 'late' | 'checkout' | 'ended';

/** 审批态（契约 §3）：pending 高风险待审 / approved 通过 / rejected 驳回 / revoked 作废 */
export type CheckinReviewStatus = 'pending' | 'approved' | 'rejected' | 'revoked';

/** `POST /activities/:id/checkins/:rid/review` 的 decision */
export type ReviewDecision = 'approve' | 'reject' | 'revoke' | 'restore';

/** 围栏：`activity.policy.fence`（米） */
export interface Fence {
  lat: number;
  lng: number;
  radius: number;
}

/** 服务端序列化后的活动（列表项与详情共用字段） */
export interface ActivityRow {
  id: string;
  code: string;
  classCode: string;
  type: ActivityType;
  title: string;
  description: string | null;
  status: ActivityStatus;
  /** false = 纯报名型活动，不提供签到（后端 `checkinEnabled`） */
  checkinEnabled: boolean;
  startAt: string;
  endAt: string;
  /** 学生侧含 windowMin/methods/enforceRoster…，但 **不含** passcode */
  policy: Partial<CheckinPolicy>;
  scorePolicy: ScorePolicy;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** 已签到人数（present + late） */
  checkinCount: number;
  /** 已批假人数（服务端给；老数据可能缺，按 0 处理） */
  leaveCount?: number;
  /** 应到人数（班级在册） */
  totalMembers: number;
  /** 报名活动：每人最多报几个组别（0 = 不限） */
  signupMaxGroups?: number;
  /** 报名组别数（列表卡直接展示） */
  groupCount?: number;
  /** 有效报名人次（confirmed + waitlist + pending） */
  signupCount?: number;
}

export interface CheckinStats {
  present: number;
  late: number;
  absent: number;
  leave: number;
  total: number;
  /** 待审条数（后端扩展字段，旧版本没有） */
  pending?: number;
  /** 已作废条数（`revoked`） */
  revoked?: number;
  /** 已签退人数（`direction='out'`） */
  out?: number;
}

/** `GET /activities/:id/groups` 的组别摘要（活动详情里内嵌） */
export interface GroupSummary {
  id: string;
  name: string;
  description: string | null;
  capacity: number;
  mode: string;
  sortOrder: number;
  confirmed: number;
  waitlist: number;
  pending: number;
}

export interface CheckinRecordView {
  id: string;
  activityId: string;
  personSno: string;
  displayName: string;
  status: CheckinStatus;
  statusLabel: string;
  direction: CheckinDirection;
  method: CheckinMethod;
  methodLabel: string;
  checkedAt: string;
  ip: string | null;
  deviceHash: string | null;
  remark: string | null;
  operatorSno: string | null;
  /** 定位签到时距围栏圆心的米数（服务端落库） */
  distM?: number | null;
  /** 签退侧留痕（后端 CheckinDetailRow 已下发） */
  outRecordId?: string | null;
  outMethod?: string | null;
  outMethodLabel?: string | null;
  outDistM?: number | null;
  outAccuracy?: number | null;
  outOperatorSno?: string | null;
  outReviewStatus?: string | null;
  outReviewStatusLabel?: string | null;
  outRemark?: string | null;
  /** 浏览器上报的定位精度（米） */
  accuracy?: number | null;
  reviewStatus?: CheckinReviewStatus;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string | null;
}

/** `GET /activities/:id` */
export interface ActivityDetail extends ActivityRow {
  stats: CheckinStats;
  groups: GroupSummary[];
  /** 当前相位：契约 §1 由服务端推导；旧后端没有该字段时前端本地兜底 */
  phase?: CheckinPhase;
  /** 服务端裁决：现在能不能签到 / 签退（比前端自己按 phase 算更权威） */
  canCheckin?: boolean;
  canCheckout?: boolean;
  myCheckin: CheckinRecordView | null;
  /** 我的签退记录（`direction='out'`）：后端补齐后用于判定「已签退」 */
  myCheckout?: CheckinRecordView | null;
  /**
   * 我自己的补签申请（可选，后端 A3 尚未在详情里下发时 undefined）。
   * 学生视角用它把「申请补签」按钮切成「补签待审批」。
   */
  myOverride?: OverrideRequestView | null;
}

/** `POST /activities/:id/checkin` 与 `.../checkin/manual` 的返回 */
export interface CheckinResult extends CheckinRecordView {
  duplicated: boolean;
  risks: string[];
  /** 提交后服务端回写的相位（可选） */
  phase?: CheckinPhase;
}

/** `GET /activities/:id/checkins` 的一行（含未签到的占位行） */
export interface AttendanceRow {
  personSno: string;
  name: string;
  status: CheckinStatus;
  statusLabel: string;
  checkedAt: string | null;
  method: CheckinMethod | null;
  methodLabel: string | null;
  remark: string | null;
  direction: CheckinDirection;
  recordId: string | null;
  operatorSno: string | null;
  placeholder: boolean;
  /** 审批态：旧后端没有该字段 → undefined，UI 显示「—」 */
  reviewStatus?: CheckinReviewStatus;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string | null;
  /** 已签到但没有签退记录（班委视角的「未签退」橙标） */
  checkoutMissing?: boolean;
  /** 签退时间（后端扩展字段） */
  checkedOutAt?: string | null;
  /**
   * 该记录关联的 RiskEvent kind 数组（契约 A5）：
   * `shared_device` / `out_of_fence` / `impossible_speed` / `low_gps_accuracy`。
   * 后端未上线该字段时为 `undefined` → UI 什么都不渲染（不猜）。
   */
  riskKinds?: string[] | null;
  /** 同 `deviceHash` 的其他人姓名（契约 A5），非空时展示「手机共用：张三、李四」 */
  deviceSharedWith?: string[] | null;
  /** IP 掩码 `a.b.c.*`（契约 A5，后端未上线时 undefined） */
  ipMasked?: string | null;
  /** 定位签到时距围栏圆心的米数（后端 A5 已返回） */
  distM?: number | null;
  /** 浏览器上报的定位精度（米） */
  accuracy?: number | null;
  /** 审批态的中文标签（后端已返回，省得前端再映射一遍） */
  reviewStatusLabel?: string | null;
}

/** 后端 CheckinDetailRow 已下发签到/签退两侧的留痕，AttendanceRow 未逐一声明，这里补齐（缺失时显示「—」） */
export interface AttendanceRowExt extends AttendanceRow {
  /** 签到：距围栏圆心米数 / 定位精度（米） */
  distM?: number | null;
  accuracy?: number | null;
  /** 签退侧留痕：方式 / 定位 / 代签人 / 审批 / 备注 */
  outRecordId?: string | null;
  outMethod?: string | null;
  outMethodLabel?: string | null;
  outDistM?: number | null;
  outAccuracy?: number | null;
  outOperatorSno?: string | null;
  outReviewStatus?: string | null;
  outReviewStatusLabel?: string | null;
  outRemark?: string | null;
}

export interface AttendanceResponse {
  activity: {
    id: string;
    code: string;
    title: string;
    classCode: string;
    status: ActivityStatus;
    type: ActivityType;
    startAt: string;
    endAt: string;
  };
  items: AttendanceRow[];
  total: number;
  stats: CheckinStats;
  /** 服务端相位（可选，供表头说明） */
  phase?: CheckinPhase;
}

/** `POST /activities/:id/checkins/:rid/review` 的返回 */
export interface CheckinReviewResult {
  id?: string;
  personSno?: string;
  displayName?: string;
  reviewStatus?: CheckinReviewStatus;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewNote?: string | null;
}

/** `GET /activities` */
export interface ActivityListResponse {
  items: ActivityRow[];
  total: number;
  page: number;
  size: number;
}

/** `GET /activities/:id/qrcode` */
export interface QrCodeResponse {
  activityId: string;
  token: string;
  maxUses: number;
  expiresAt: string;
  /** 二维码内容（`<WEB_BASE_URL>/checkin?a=<id>&t=<token>`） */
  payload: string;
  /** 后端 qrcode 库直出的 SVG 字符串 */
  svg: string;
}

/** `GET /checkin/mine` */
export interface MyCheckinItem {
  id: string;
  activityId: string;
  activityCode: string;
  activityTitle: string;
  activityType: ActivityType;
  activityStatus: ActivityStatus;
  classCode: string;
  startAt: string;
  endAt: string;
  status: CheckinStatus;
  statusLabel: string;
  method: CheckinMethod;
  methodLabel: string;
  checkedAt: string;
  remark: string | null;
}

export interface MyCheckinResponse {
  items: MyCheckinItem[];
  total: number;
  limit: number;
}

/** 新建活动的表单载荷（对应 `createActivitySchema`） */
export interface CreateActivityPayload {
  title: string;
  classCode: string;
  type: ActivityType;
  startAt: string;
  endAt: string;
  checkinPolicy: {
    windowMin: number;
    methods: ('qr' | 'manual' | 'location')[];
    enforceRoster: boolean;
    allowCheckout?: boolean;
    fence?: { lat: number; lng: number; radius: number };
  };
  scorePolicy: { category: ActivityType; eventPoints: number };
}

/* -------------------------------------------------------------------------- */
/* 第二轮补齐（docs/11 A1/A2/A3/A5/A7/A9）                                     */
/* -------------------------------------------------------------------------- */

/**
 * `POST /activities/:id/checkins/batch` 的返回（契约 A2）。
 * `succeeded`/`failed` 逐人独立，失败不影响他人 → UI 必须逐人列原因。
 */
export interface BatchCheckinResponse {
  ok?: boolean;
  succeeded: { sno: string; name?: string | null }[];
  failed: { sno: string; reason: string }[];
}

/** `POST /activities/:id/overrides` 的返回（契约 A3） */
export interface OverrideRequestResponse {
  id: string;
  reviewStatus: CheckinReviewStatus;
}

/** 我自己的补签申请（详情可选下发 / 提交后本地回显） */
export interface OverrideRequestView {
  id: string;
  reviewStatus: CheckinReviewStatus;
  reason?: string | null;
  direction?: CheckinDirection;
  requestedAt?: string | null;
}

/** `GET /activities/:id/risks` 的一行（契约 A7，`kindLabel` 由后端给中文） */
export interface RiskItem {
  id: string;
  kind: string;
  /** 后端中文标签；缺失时前端用 `riskMeta()` 本地映射兜底 */
  kindLabel?: string | null;
  personSno: string;
  personName: string;
  at: string;
  detail?: unknown;
}

/** `GET /activities/:id/risks` 的返回 */
export interface RisksResponse {
  items: RiskItem[];
}

/** `GET /me/attendance?classCode=` 的返回（契约 A9） */
export interface MyAttendanceResponse {
  /** 应到场次（分母） */
  total: number;
  /** 已签到场次（分子） */
  attended: number;
  /** 百分比数值（0–100，后端给；缺失时前端按 attended/total 算） */
  rate?: number;
  present?: number;
  late?: number;
  leave?: number;
  absent?: number;
}

/* -------------------------------------------------------------------------- */
/* 极简模式：GET /checkin/todo（学生本人视角的「我现在该签什么」快照）          */
/* -------------------------------------------------------------------------- */

/** 极简页能替用户做的事（后端 `TodoAction`） */
export type TodoAction = 'checkin' | 'checkout' | 'none';

/**
 * 需要什么凭证；`null` = 签退免凭证或当前无需动作。
 * `location` 一定代表「坐标即凭证」，`autoRunnable` 进一步区分有没有围栏。
 */
/**
 * 签到需要什么凭证。
 *
 * `qr+location`：两种方式都开启时服务端要求**都满足**（AND），
 * 只报一个会让前端给出错误的动作提示（点「允许定位」→ 400）。
 * `passcode` 已从策略里移除，仅为兼容历史快照保留读法。
 */
export type TodoCredential = 'passcode' | 'qr' | 'location' | 'qr+location' | 'manual' | null;

/** 快照里我的某条记录（后端只回这三个字段，够渲染结论卡） */
export interface TodoRecordRef {
  status: CheckinStatus | string;
  checkedAt: string;
  method: CheckinMethod | string;
}

/** `GET /checkin/todo` 的一条（逐字段对齐后端 `checkin.todo.ts` 的 `TodoItem`） */
export interface TodoItem {
  activityId: string;
  code: string;
  title: string;
  type: ActivityType | string;
  startAt: string;
  endAt: string;
  /** 服务端推导的相位 —— 前端不再自己算 */
  phase: CheckinPhase;
  action: TodoAction;
  /** 方式含 `location` 且有围栏 → 权限已授予时可零点击完成 */
  autoRunnable: boolean;
  /**
   * 我已获批本场请假（服务端判定）。
   *
   * 注意它**不阻止**签到：请了假还来的人照样能签，
   * 只是界面不再催他。
   */
  onLeave?: boolean;
  /**
   * 是否要求签退。
   *
   * 不要用 `windows.checkoutEnd` 判断 —— 它总是有值（策略无关的产物）。
   */
  allowCheckout: boolean;
  requires: TodoCredential;
  myCheckin: TodoRecordRef | null;
  myCheckout: TodoRecordRef | null;
  /** `action==='none'` 时的一句话原因（前端直接当灰字） */
  reason: string | null;
  /**
   * 相位窗口的精确边界。
   *
   * 只用于**显示**倒计时/进度，相位判定仍以 `phase` 为准 ——
   * 不要拿它自己算相位（本地时钟偏差会把"迟到"算成"签到中"）。
   */
  windows: {
    openFrom: string;
    lateFrom: string;
    checkinEnd: string;
    /** 活动/课程开始时刻（后端已下发；旧快照可能缺失） */
    startAt?: string;
    endAt: string;
    lateUntil: string;
    checkoutEnd: string;
    /**
     * 还能不能签到，直到这一刻。
     *
     * 开签退的活动 = max(min(startAt+W, endAt), lateUntil)（短活动取 checkinEnd）；
     * 不开签退 = checkoutEnd（endAt+W）。与服务端 checkinDeadline() 同源，
     * 倒计时用这一条边界，不要用 endAt 代替。
     */
    checkinUntil?: string;
  };
}

/** `GET /checkin/todo` 的返回 */
export interface CheckinTodoSnapshot {
  /** 服务端当前时间（ISO）：倒计时以它为准，不信本地时钟 */
  now: string;
  items: TodoItem[];
  /** 下一个「即将开放签到」的时刻；没有则 null */
  nextAt: string | null;
}
