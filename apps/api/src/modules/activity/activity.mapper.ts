import { BadRequestException } from '@nestjs/common';
import type { Activity, CheckinRecord } from '@classplus/db';
import type { CheckinPolicy } from '@classplus/shared';
import {
  CHECKIN_METHOD_LABELS,
  CHECKIN_STATUS_LABELS,
  normalizeCheckinPolicy,
  normalizeScorePolicy,
} from './activity.policy';

/**
 * 对外序列化。
 *
 * 铁律：Prisma 的 BigInt 主键不能直接进 JSON.stringify（会抛 TypeError），
 * 所有 id 在这里统一转 string；DateTime 保持 Date 对象，交给 Nest 的 JSON 序列化输出 ISO。
 */

export interface ActivityCounts {
  checkinCount?: number;
  /** 已批假人数：列表卡要能看出「已签到 17/31」里有多少是请假 */
  leaveCount?: number;
  totalMembers?: number;
  /** 报名组别数（供活动选择器卡片直接展示，避免 N+1） */
  groupCount?: number;
  /** 有效报名人次（confirmed + waitlist + pending） */
  signupCount?: number;
  privileged?: boolean;
}

export interface SerializedActivity {
  id: string;
  code: string;
  classCode: string;
  type: string;
  title: string;
  description: string | null;
  status: string;
  checkinEnabled: boolean;
  /** 报名活动：每人最多可报几个组别（0 = 不限） */
  signupMaxGroups: number;
  startAt: Date;
  endAt: Date;
  policy: Partial<CheckinPolicy>;
  scorePolicy: ReturnType<typeof normalizeScorePolicy>;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  checkinCount: number;
  /** 已批假人数（与 checkinCount 同源，列表卡上并列显示） */
  leaveCount: number;
  totalMembers: number;
  groupCount: number;
  signupCount: number;
}

/** 活动 id 只接受纯数字，非法格式直接 400（不要落到 Prisma 的类型错误） */
export function parseActivityId(raw: string | undefined): bigint {
  const text = (raw ?? '').trim();
  if (!/^\d{1,19}$/.test(text)) {
    throw new BadRequestException({ code: 'bad_activity_id', message: '活动 ID 不合法' });
  }
  const id = BigInt(text);
  // 19 位数字也可能超过 PostgreSQL bigint 上限（9223372036854775807）；
  // 直接交给 Prisma 会变成 500，这里按非法 ID 拦截。
  if (id > BIGINT_MAX) {
    throw new BadRequestException({ code: 'bad_activity_id', message: '活动 ID 不合法' });
  }
  return id;
}

/** PostgreSQL BIGINT / Prisma BigInt 的上限 */
export const BIGINT_MAX = 9223372036854775807n;

export function serializeActivity(activity: Activity, counts: ActivityCounts = {}): SerializedActivity {
  const policy = normalizeCheckinPolicy(activity.policy);
  /**
   * 学生视角不下发围栏**圆心**（2026-12-09 安全审查 M5）。
   *
   * ## 原来的问题
   *
   * 这段写着"privileged ? policy : {...policy, fence: policy.fence}"，
   * 两个分支内容**完全一样**，等于什么都没裁。注释里承诺的
   * "privileged=false → passcode 被置 undefined"也从未实现过
   * （`checkinPolicySchema` 里根本没有 passcode 字段）。
   *
   * 后果不只是"信息多余"：把 `fence.lat/lng` 精确下发给每个学生，
   * 等于直接告诉他们定位签到该填哪个坐标 —— 客户端自己算一次就是
   * `distM = 0`，围栏判定彻底失效。这一条把"有心人才会做"
   * 变成了"复制粘贴就能做"。
   *
   * ## 现在下发什么
   *
   * 学生只需要知道"有没有围栏""半径多大"（用于界面提示"距签到点 X 米"
   * 这种文案），**不需要知道圆心在哪**。距离由服务端在提交响应里回。
   */
  const visiblePolicy: Partial<CheckinPolicy> = counts.privileged
    ? policy
    : {
        methods: policy.methods,
        allowCheckout: policy.allowCheckout,
        windowMin: policy.windowMin,
        enforceRoster: policy.enforceRoster,
        // 只给"有没有 / 半径多少"，圆心归零
        fence: policy.fence
          ? { lat: 0, lng: 0, radius: policy.fence.radius }
          : undefined,
      };

  return {
    id: String(activity.id),
    code: activity.code,
    classCode: activity.classCode,
    type: activity.type,
    title: activity.title,
    description: activity.description ?? null,
    status: activity.status,
    checkinEnabled: activity.checkinEnabled,
    signupMaxGroups: activity.signupMaxGroups,
    startAt: activity.startAt,
    endAt: activity.endAt,
    policy: visiblePolicy,
    scorePolicy: normalizeScorePolicy(activity.scorePolicy),
    createdBy: activity.createdBy,
    createdAt: activity.createdAt,
    updatedAt: activity.updatedAt,
    checkinCount: counts.checkinCount ?? 0,
    leaveCount: counts.leaveCount ?? 0,
    totalMembers: counts.totalMembers ?? 0,
    groupCount: counts.groupCount ?? 0,
    signupCount: counts.signupCount ?? 0,
  };
}

export function serializeCheckinRecord(record: CheckinRecord) {
  return {
    id: String(record.id),
    activityId: String(record.activityId),
    personSno: record.personSno,
    displayName: record.displayName,
    status: record.status,
    statusLabel: CHECKIN_STATUS_LABELS[record.status] ?? record.status,
    direction: record.direction,
    method: record.method,
    methodLabel: CHECKIN_METHOD_LABELS[record.method] ?? record.method,
    checkedAt: record.checkedAt,
    ip: record.ip ?? null,
    deviceHash: record.deviceHash ?? null,
    remark: record.remark ?? null,
    operatorSno: record.operatorSno ?? null,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 服务端本地时区的 `YYYY-MM-DD HH:mm`，只用于 400 message 与 Excel 展示 */
export function formatDateTime(value: Date | null | undefined): string {
  if (!value) return '';
  return (
    `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ` +
    `${pad(value.getHours())}:${pad(value.getMinutes())}`
  );
}

/** 只要 `HH:mm`，用于「11:15 以后才能签退」这类短提示 */
export function formatTimeOfDay(value: Date | null | undefined): string {
  if (!value) return '';
  return `${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

/** Excel 里要精确到秒 */
export function formatDateTimeSecond(value: Date | null | undefined): string {
  if (!value) return '';
  return `${formatDateTime(value)}:${pad(value.getSeconds())}`;
}
