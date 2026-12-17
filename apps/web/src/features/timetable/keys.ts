/** 课表域 query key —— 复用基座 `lib/query.ts`（前缀 `['timetable', classCode]` 一次刷全部） */

import { queryKeys } from '@/lib/query';

export const timetableKeys = {
  /** GET /timetable?classCode&week */
  week: (classCode: string | null, week: number | null) => queryKeys.timetableWeek(classCode, week),
  /** GET /timetable/today */
  today: (classCode: string | null) => queryKeys.timetableToday(classCode),
  /** 前缀：改课/调课/节次之后把整周 + 今日一起刷掉 */
  all: (classCode: string | null) => ['timetable', classCode] as const,
};
