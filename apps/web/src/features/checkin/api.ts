/**
 * 签到域接口封装 —— 路径一律相对 `/api`（基座 `api.ts` 的约定），
 * 返回值形状见 `./types.ts`（逐字段对齐后端实现）。
 */

import { api } from '@/lib/api';
import { deviceHash } from '@/lib/device';
import { triggerDownload } from '@/lib/download';
import type {
  ActivityDetail,
  ActivityListResponse,
  ActivityRow,
  ActivityStatus,
  ActivityType,
  AttendanceResponse,
  BatchCheckinResponse,
  CheckinDirection,
  CheckinRecordView,
  CheckinResult,
  CheckinReviewResult,
  CheckinStatus,
  CheckinTodoSnapshot,
  MyAttendanceResponse,
  MyCheckinResponse,
  OverrideRequestResponse,
  QrCodeResponse,
  ReviewDecision,
  RisksResponse,
} from './types';

export interface ListActivitiesParams {
  classCode?: string;
  status?: string;
  q?: string;
  page?: number;
  size?: number;
}

/**
 * 建活动 / 改活动共用的可写字段 —— 对齐后端 `createActivitySchema` 与
 * `updateActivitySchema` 的白名单（`classCode` / `type` 只在建时可写：PATCH 会 strip）。
 * `checkinPolicy` 走服务端「深一层合并」，未提交的 key 保留旧值。
 */
export interface ActivityWritablePayload {
  title: string;
  description?: string;
  startAt: string;
  endAt: string;
  checkinPolicy: {
    windowMin: number;
    methods: ('qr' | 'manual' | 'location')[];
    allowCheckout?: boolean;
    enforceRoster?: boolean;
    fence?: { lat: number; lng: number; radius: number };
  };
  /** 活动用途：false = 纯报名活动（不进签到页、不收签到） */
  checkinEnabled?: boolean;
  scorePolicy: { category: ActivityType; eventPoints: number };
}

export interface CreateActivityPayload extends ActivityWritablePayload {
  classCode: string;
  type: ActivityType;
}

/** 路径参数统一编码：活动/记录 ID 可能来自路由参数或二维码链接，不能原样拼进 URL */
const pathId = (value: string): string => encodeURIComponent(value);

export const checkinApi = {
  /** GET /activities */
  listActivities(params: ListActivitiesParams = {}) {
    return api.get<ActivityListResponse>('/activities', {
      query: {
        classCode: params.classCode,
        status: params.status,
        // 签到页只列「开启了签到」的活动：纯报名型活动（报名分组/宣讲报名）不出现
        checkinEnabled: 'true',
        q: params.q,
        page: params.page ?? 1,
        size: params.size ?? 100,
      },
    });
  },

  /** POST /activities —— 只有班委及以上（后端 `assertOfficer` 会把关） */
  createActivity(payload: CreateActivityPayload) {
    return api.post<ActivityRow>('/activities', payload);
  },

  /**
   * PATCH /activities/:id —— 改标题/说明/起止时间/签到策略/计分策略。
   * 后端白名单外字段（`classCode`/`type`）会被 zod strip，传了也不生效。
   */
  updateActivity(activityId: string, payload: ActivityWritablePayload) {
    return api.patch<ActivityRow>(`/activities/${pathId(activityId)}`, payload);
  },

  /** GET /activities/:id */
  detail(activityId: string) {
    return api.get<ActivityDetail>(`/activities/${pathId(activityId)}`);
  },

  /** PATCH /activities/:id/status —— 只能走白名单流转 */
  setStatus(activityId: string, status: ActivityStatus) {
    return api.patch<ActivityRow>(`/activities/${pathId(activityId)}/status`, { status });
  },

  /** GET /activities/:id/qrcode —— {token,expiresAt,svg,payload,maxUses} */
  qrcode(activityId: string) {
    return api.get<QrCodeResponse>(`/activities/${pathId(activityId)}/qrcode`);
  },

  /** POST /activities/:id/checkin —— 自助签到（服务端判定 present/late） */
  selfCheckin(
    activityId: string,
    body: {
      token?: string;
      direction?: 'in' | 'out';
      /** 围栏活动必带：服务端 Haversine 判定，越界 403 `fence_outside` */
      lat?: number;
      lng?: number;
      accuracy?: number;
      /** 设备指纹：服务端用它做「同设备多账号」风险判定 */
      deviceHash?: string;
    },
  ) {
    return api.post<CheckinResult>(`/activities/${pathId(activityId)}/checkin`, {
      ...body,
      // 每次调用都现算：同一个浏览器得到稳定值，不同设备才不同
      deviceHash: body.deviceHash ?? deviceHash(),
      direction: body.direction ?? 'in',
    });
  },

  /**
   * POST /activities/:id/checkins/:rid/review —— 审批单条记录（契约 §3）
   * `decision`：approve / reject / revoke / restore；`note` 写审计。
   */
  review(
    activityId: string,
    recordId: string,
    body: { decision: ReviewDecision; note?: string },
  ) {
    return api.post<CheckinReviewResult>(
      `/activities/${pathId(activityId)}/checkins/${pathId(recordId)}/review`,
      body,
    );
  },

  /** POST /activities/:id/checkin/manual —— 班委代签/改判 */
  manualMark(
    activityId: string,
    body: { sno: string; status: string; remark?: string; direction?: 'in' | 'out' },
  ) {
    return api.post<CheckinResult>(`/activities/${pathId(activityId)}/checkin/manual`, body);
  },

  /** GET /activities/:id/checkins —— 应到人员全量（未签到补 absent 占位） */
  attendance(activityId: string) {
    return api.get<AttendanceResponse>(`/activities/${pathId(activityId)}/checkins`);
  },

  /**
   * POST /activities/:id/checkins/batch —— 批量代签（契约 A2）。
   * 逐人独立：订单里 `failed` 带每个人自己的 reason，前端必须逐人展示。
   */
  batchMark(
    activityId: string,
    body: { direction: CheckinDirection; snos: string[]; note?: string },
  ) {
    return api.post<BatchCheckinResponse>(`/activities/${pathId(activityId)}/checkins/batch`, {
      direction: body.direction,
      snos: body.snos,
      ...(body.note ? { note: body.note } : {}),
    });
  },

  /**
   * PATCH /activities/:id/checkins/:rid —— **改判**（契约 A1）。
   * 服务端只改 `status`/`remark`，不动 `checkedAt`/`method`/`operatorSno`；
   * 与 `manualMark`（代签/补录，会写当前时间）语义完全不同，别混用。
   */
  overrideStatus(
    activityId: string,
    recordId: string,
    body: { status: CheckinStatus; note?: string },
  ) {
    return api.patch<CheckinRecordView>(`/activities/${pathId(activityId)}/checkins/${pathId(recordId)}`, {
      status: body.status,
      ...(body.note ? { note: body.note } : {}),
    });
  },

  /** GET /activities/:id/risks —— 风险线索（契约 A7，班委） */
  risks(activityId: string) {
    return api.get<RisksResponse>(`/activities/${pathId(activityId)}/risks`);
  },

  /** GET /me/attendance?classCode= —— 我的出勤率（契约 A9） */
  myAttendance(classCode?: string | null) {
    return api.get<MyAttendanceResponse>('/me/attendance', { query: { classCode } });
  },

  /** POST /activities/:id/overrides —— 学生申请补签（契约 A3） */
  requestOverride(
    activityId: string,
    body: { reason: string; direction?: CheckinDirection; sno?: string },
  ) {
    return api.post<OverrideRequestResponse>(`/activities/${pathId(activityId)}/overrides`, {
      reason: body.reason,
      direction: body.direction ?? 'in',
      ...(body.sno ? { sno: body.sno } : {}),
    });
  },

  /** GET /checkin/mine */
  myCheckins(params: { classCode?: string; limit?: number } = {}) {
    return api.get<MyCheckinResponse>('/checkin/mine', {
      query: { classCode: params.classCode, limit: params.limit ?? 50 },
    });
  },

  /**
   * GET /checkin/todo —— 极简签到页的唯一数据源。
   *
   * 服务端一次给出「我现在该签什么」：相位、动作、需要的凭证、我签过没有、下一个开放时间。
   * 相位不在前端重算，避免与提交时的裁决漂移。
   */
  /**
   * @param classCode 传入时只返回该班的待办。
   *
   * 必须传：不传的话服务端按"我所有工作区"返回，
   * 切到别的班后页面会继续显示上一个班的活动（实测 bug）。
   */
  todo(classCode?: string | null) {
    return api.get<CheckinTodoSnapshot>('/checkin/todo', {
      query: classCode ? { classCode } : undefined,
    });
  },
};

/**
 * 导出考勤 Excel。
 *
 * ## 为什么从 blob 改成「先换直链，再让平台去下」
 *
 * 原来这里是 `api.response()` 取 blob → `createObjectURL` → `<a download>`。
 * 桌面浏览器正常，**移动端 WebView 静默失败**：Android WebView 只接管
 * 真实网络请求触发的下载，`blob:` URL 不产生请求，`DownloadListener`
 * 收不到回调 —— 表现为"点了没反应"，连报错都没有。
 * iOS 主屏 PWA 下 `a[download]` 同样有缺陷。
 *
 * 所以后端加了 `?as=url`：生成一次 xlsx、签发票据（120 秒）、返回
 * `{ url: '/api/download/<token>', name, expiresAt }`。
 * 这里拿到 url 后交给 `triggerDownload()`，由它按「原生桥 → 真实 <a href>」
 * 顺序选择通道。详见 `apps/web/src/lib/download.ts` 的文件头注释。
 */
export async function downloadAttendanceXlsx(activityId: string, fallbackName: string) {
  const link = await api.get<{ url: string; name: string; bytes: number; expiresAt: number }>(
    `/activities/${pathId(activityId)}/export.xlsx`,
    { query: { as: 'url' } },
  );
  triggerDownload(link.url, link.name || fallbackName);
  return link.name || fallbackName;
}
