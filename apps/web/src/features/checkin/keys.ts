/**
 * 签到域的 query key。
 *
 * 基座 `src/lib/query.ts` 里的既有键一律直接复用；只有基座还没覆盖的
 * （考勤明细 / 二维码 / 按班级切分的我的记录）在这里补齐，命名沿用同一套前缀，
 * 保证 `invalidateQueries({ queryKey: ['activity', id] })` 这类前缀刷新能连带命中。
 */

import { queryKeys } from '@/lib/query';

export const checkinKeys = {
  /** 活动列表（复用基座键） */
  list: (classCode: string | null, status?: string) => queryKeys.activities(classCode, status),
  /** `['activities']` 前缀：新建活动后一次刷掉全部筛选组合 */
  listPrefix: ['activities'] as const,
  /** 活动详情（复用基座键） */
  detail: (activityId: string) => queryKeys.activity(activityId),
  /** 考勤明细 `GET /activities/:id/checkins` */
  attendance: (activityId: string) => ['activity', activityId, 'attendance'] as const,
  /** 风险线索 `GET /activities/:id/risks`（契约 A7，折叠时才拉） */
  risks: (activityId: string) => ['activity', activityId, 'risks'] as const,
  /** 我的出勤率 `GET /me/attendance?classCode=`（契约 A9） */
  myAttendance: (classCode: string | null) =>
    ['checkin', 'attendance', classCode ?? 'all'] as const,
  myAttendancePrefix: ['checkin', 'attendance'] as const,
  /** 投屏二维码 `GET /activities/:id/qrcode` */
  qrcode: (activityId: string) => ['activity', activityId, 'qrcode'] as const,
  /** 我的签到 `GET /checkin/mine?classCode=` */
  myCheckins: (classCode: string | null) => ['checkin', 'mine', classCode ?? 'all'] as const,
  myCheckinsPrefix: ['checkin', 'mine'] as const,
  /**
   * 极简模式的唯一数据源 `GET /checkin/todo`。
   * 前缀 `['checkin','todo']`：签到/签退成功后一次刷掉全部工作区的快照。
   */
  todo: (classCode: string | null) => ['checkin', 'todo', classCode ?? 'all'] as const,
  todoPrefix: ['checkin', 'todo'] as const,
  /** 「我的签到记录」折叠行的摘要（只取最近 1 条，展开时才拉全量 MyRecords） */
  myCheckinsLatest: (classCode: string | null) =>
    ['checkin', 'mine', classCode ?? 'all', 'latest'] as const,
};
