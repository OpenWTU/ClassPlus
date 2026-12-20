import { BadRequestException } from '@nestjs/common';
import type { CheckinRecord } from '@classplus/db';
import { mergeLeave, summarize } from '../activity/roster.service';
import { CHECKIN_METHOD_LABELS, CHECKIN_STATUS_LABELS } from '../activity/activity.policy';
import { BIGINT_MAX, serializeCheckinRecord } from '../activity/activity.mapper';
import { REVIEW_STATUS_LABELS, type ReviewStatus } from './checkin.review';

/** 共用标签表已含 location / reverse_qr；保留兜底映射，避免历史脏值回显原始枚举 */
export const METHOD_LABELS: Record<string, string> = {
  ...CHECKIN_METHOD_LABELS,
  location: '定位',
  reverse_qr: '学生码',
};

/** 签到明细的一行：应到人员一定有行，未签到补 absent 占位 */
export interface CheckinDetailRow {
  personSno: string;
  name: string;
  status: string;
  statusLabel: string;
  checkedAt: Date | null;
  method: string | null;
  methodLabel: string | null;
  remark: string | null;
  direction: string;
  recordId: string | null;
  operatorSno: string | null;
  /** true = 名册内无签到记录，服务端补的占位行 */
  placeholder: boolean;
  onLeave?: boolean;
  reviewStatus: ReviewStatus;
  reviewStatusLabel: string;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
  distM: number | null;
  accuracy: number | null;
  checkedOutAt: Date | null;
  outRecordId: string | null;
  outMethod: string | null;
  outMethodLabel: string | null;
  outDistM: number | null;
  outAccuracy: number | null;
  outOperatorSno: string | null;
  outReviewStatus: ReviewStatus | null;
  outReviewStatusLabel: string | null;
  outRemark: string | null;
  checkoutMissing: boolean;
  ipMasked: string | null;
  deviceSharedWith: string[];
  riskKinds: string[];
}

export interface CheckinListStats {
  present: number;
  late: number;
  leave: number;
  absent: number;
  pending: number;
  revoked: number;
  out: number;
  total: number;
}

export interface CheckinRowExtras {
  checkedOutAt: Date | null;
  checkoutMissing: boolean;
  ipMasked: string | null;
  deviceSharedWith: string[];
  riskKinds: string[];
  outRecord?: CheckinRecord | null;
}

/** 统计口径：只统计 approved；pending 单独计数；revoked/rejected/无记录都归 absent */
export function computeCheckinStats(
  rosterSize: number,
  records: { personSno: string; status: string; reviewStatus: string; direction?: string }[],
  outCount?: number,
  leaveSnos?: Set<string>,
): CheckinListStats {
  const first = new Map<string, { personSno: string; status: string; reviewStatus: string }>();
  for (const record of records) {
    if (record.direction && record.direction !== 'in') continue;
    if (!first.has(record.personSno)) {
      first.set(record.personSno, record);
    }
  }

  const approved = [...first.values()].filter((record) => record.reviewStatus === 'approved');
  const counted = summarize(approved);

  let pending = 0;
  let revoked = 0;
  for (const record of first.values()) {
    if (record.reviewStatus === 'pending') pending += 1;
    else if (record.reviewStatus === 'revoked') revoked += 1;
  }

  const merged = mergeLeave(counted, [...first.values()], leaveSnos ?? []);
  const leave = merged.leave;
  const attended = counted.present + counted.late;
  const total = Math.max(rosterSize, 0);
  return {
    ...counted,
    leave,
    pending,
    revoked,
    out: outCount ?? 0,
    total,
    absent: Math.max(0, total - attended - pending - leave),
  };
}

export function serializeCheckinDetailRecord(record: CheckinRecord) {
  return {
    ...serializeCheckinRecord(record),
    methodLabel: METHOD_LABELS[record.method] ?? record.method,
    reviewStatus: record.reviewStatus,
    reviewStatusLabel: REVIEW_STATUS_LABELS[record.reviewStatus] ?? record.reviewStatus,
    reviewedBy: record.reviewedBy ?? null,
    reviewedAt: record.reviewedAt ?? null,
    reviewNote: record.reviewNote ?? null,
    distM: record.distM ?? null,
    accuracy: record.accuracy ?? null,
  };
}

export function buildEmptyCheckinRow(
  personSno: string,
  name: string,
  onLeave = false,
): CheckinDetailRow {
  return {
    personSno,
    name,
    status: onLeave ? 'leave' : 'absent',
    statusLabel: onLeave ? CHECKIN_STATUS_LABELS.leave : CHECKIN_STATUS_LABELS.absent,
    onLeave: onLeave || undefined,
    checkedAt: null,
    method: null,
    methodLabel: null,
    remark: null,
    direction: 'in',
    recordId: null,
    operatorSno: null,
    placeholder: true,
    reviewStatus: 'approved',
    reviewStatusLabel: REVIEW_STATUS_LABELS.approved,
    reviewedBy: null,
    reviewedAt: null,
    reviewNote: null,
    distM: null,
    accuracy: null,
    checkedOutAt: null,
    checkoutMissing: false,
    ipMasked: null,
    deviceSharedWith: [],
    riskKinds: [],
    outRecordId: null,
    outMethod: null,
    outMethodLabel: null,
    outDistM: null,
    outAccuracy: null,
    outOperatorSno: null,
    outReviewStatus: null,
    outReviewStatusLabel: null,
    outRemark: null,
  };
}

export function buildCheckinDetailRow(
  personSno: string,
  name: string,
  record: CheckinRecord,
  extras: CheckinRowExtras,
): CheckinDetailRow {
  const out = extras.outRecord ?? null;
  return {
    personSno,
    name: name || record.displayName,
    status: record.status,
    statusLabel: CHECKIN_STATUS_LABELS[record.status] ?? record.status,
    checkedAt: record.checkedAt,
    method: record.method,
    methodLabel: METHOD_LABELS[record.method] ?? record.method,
    remark: record.remark ?? null,
    direction: record.direction,
    recordId: String(record.id),
    operatorSno: record.operatorSno ?? null,
    placeholder: false,
    reviewStatus: record.reviewStatus,
    reviewStatusLabel: REVIEW_STATUS_LABELS[record.reviewStatus] ?? record.reviewStatus,
    reviewedBy: record.reviewedBy ?? null,
    reviewedAt: record.reviewedAt ?? null,
    reviewNote: record.reviewNote ?? null,
    distM: record.distM ?? null,
    accuracy: record.accuracy ?? null,
    checkedOutAt: extras.checkedOutAt,
    checkoutMissing: extras.checkoutMissing,
    outRecordId: out ? String(out.id) : null,
    outMethod: out?.method ?? null,
    outMethodLabel: out ? (METHOD_LABELS[out.method] ?? out.method) : null,
    outDistM: out?.distM ?? null,
    outAccuracy: out?.accuracy ?? null,
    outOperatorSno: out?.operatorSno ?? null,
    outReviewStatus: out?.reviewStatus ?? null,
    outReviewStatusLabel: out
      ? (REVIEW_STATUS_LABELS[out.reviewStatus] ?? out.reviewStatus)
      : null,
    outRemark: out?.remark ?? null,
    ipMasked: extras.ipMasked,
    deviceSharedWith: extras.deviceSharedWith,
    riskKinds: extras.riskKinds,
  };
}

export function todoRecordRef(record: CheckinRecord): {
  status: string;
  checkedAt: string;
  method: string;
} {
  return {
    status: record.status,
    checkedAt: record.checkedAt.toISOString(),
    method: record.method,
  };
}

export function parseRecordId(raw: string | undefined): bigint {
  const text = (raw ?? '').trim();
  if (!/^\d{1,19}$/.test(text)) {
    throw new BadRequestException({ code: 'bad_record_id', message: '签到记录 ID 不合法' });
  }
  const id = BigInt(text);
  if (id > BIGINT_MAX) {
    throw new BadRequestException({ code: 'bad_record_id', message: '签到记录 ID 不合法' });
  }
  return id;
}
