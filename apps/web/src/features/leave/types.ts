/**
 * 请假域前端类型 —— 逐字段对齐 `apps/api/src/modules/score/leave.service.ts` 的 `mapLeave`。
 *
 * 两签制留痕字段后端实际叫 `leader*`（班长）；契约文档里写成 `final*`，
 * 这里两者都声明（`final*` 可选），渲染时优先取 `leader*`，谁下发都能显示。
 */

export type LeaveStatus = 'pending' | 'officer_approved' | 'approved' | 'rejected' | 'cancelled';

export type LeaveAction = 'approve' | 'reject' | 'cancel';

/** 一条请假记录（`mapLeave` 的返回） */
export interface LeaveRow {
  id: string;
  personSno: string;
  personName: string;
  classCode: string;
  /** 按活动请假时指向具体签到活动；时段式的历史数据为 null */
  activityId?: string | null;
  /** 后端下发 ISO 字符串（JSON 序列化后） */
  startAt: string;
  endAt: string;
  status: LeaveStatus;
  reason: string | null;
  /** 班委初审留痕 */
  officerBy: string | null;
  /** 审批人姓名：有就显示姓名，没有退回学号 */
  officerName?: string | null;
  officerAt: string | null;
  officerNote: string | null;
  /** 班长终审留痕（契约文档里叫 final*） */
  leaderBy: string | null;
  leaderName?: string | null;
  leaderAt: string | null;
  leaderNote: string | null;
  /** 兼容旧命名：别名，可能不存在 */
  finalBy?: string | null;
  finalAt?: string | null;
  finalNote?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** `GET /leaves` */
export interface LeaveListResponse {
  items: LeaveRow[];
  total: number;
  page: number;
  size: number;
  /** self = 只看自己；class = 全班（班委及以上） */
  scope: 'self' | 'class';
}

/** `POST /leaves?classCode=` 的 body（后端 `createLeaveSchema`） */
export interface CreateLeaveBody {
  /** 按活动请假（当前主路径）：一次最多 20 个未开始的签到活动 */
  activityIds?: string[];
  /** 班委及以上代同学请假时指定对象；不传就是给自己请 */
  snos?: string[];
  /** 兼容旧的时间段请假（不传 activityIds 时使用） */
  startAt?: string;
  endAt?: string;
  /** 2–500 字 */
  reason: string;
}

/** 按活动请假/批量代请返回 `{created, rows}`；旧的时间段请假返回单条 LeaveRow */
export interface CreateLeaveBatchResult {
  created: number;
  rows: LeaveRow[];
}

export type CreateLeaveResponse = LeaveRow | CreateLeaveBatchResult;

/** `POST /leaves/:id/action` 的 body（后端 `leaveActionSchema`） */
export interface LeaveActionBody {
  action: LeaveAction;
  /** ≤255 字 */
  note?: string;
}
