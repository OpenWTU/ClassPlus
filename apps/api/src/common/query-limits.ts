/**
 * 后端批量查询安全上限常量。
 *
 * 防止跨学期或历史数据长期累积后，未加 `take` 的 `findMany` 将整表拉入 Node 堆内存。
 * 数值显著高于正常单班单学期规模，确保常规业务无感且极端场景不触发 OOM。
 */
export const QUERY_LIMITS = {
  /** 单次统计/归档/总览最多扫描的活动数 */
  MAX_ACTIVITIES: 2000,
  /** 单次考勤/签到记录批量拉取上限 */
  MAX_CHECKIN_RECORDS: 10_000,
  /** 单次请假记录批量拉取上限 */
  MAX_LEAVE_REQUESTS: 5000,
  /** 单次归档标记或文件对象批量检索上限 */
  MAX_ARCHIVE_ITEMS: 2000,
} as const;
