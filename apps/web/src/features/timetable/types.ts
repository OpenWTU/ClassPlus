/**
 * 课表域前端类型 —— 对齐 `docs/07-API契约-通知待办课表.md` §9 与 Prisma
 * `CourseSlot` / `ScheduleChange` / `PeriodTime`。
 *
 * 关键语义：
 *  - `weekParity=odd|even` 的课只在对应周出现（后端已过滤，前端只展示）；
 *  - `change.kind`：`cancel` 停课 / `swap` 调课（payload 带 toDate/toStartPeriod/toEndPeriod）
 *    / `add` 补课（payload 带完整课程信息）；
 *  - `GET /timetable/today` 额外给 `periodText` / `timeText` / `state`。
 */

export type WeekParity = 'all' | 'odd' | 'even';
export type SlotState = 'done' | 'ongoing' | 'upcoming';
export type ChangeKind = 'cancel' | 'swap' | 'add';

export interface PeriodTime {
  period: number;
  startTime: string;
  endTime: string;
}

export interface ScheduleChange {
  id: string;
  /** `YYYY-MM-DD` */
  date: string;
  kind: ChangeKind | string;
  slotId: string | null;
  payload: Record<string, unknown> | null;
}

export interface SlotFence {
  lat: number;
  lng: number;
  radius: number;
}

/** 日视图里「补课」块自带的调整标记（只有 kind，详情去顶层 changes 按 id 取） */
export interface SlotChangeMark {
  kind: string;
  id?: string;
  changeId?: string;
  date?: string;
  slotId?: string | null;
  payload?: Record<string, unknown> | null;
}

export interface SlotMovedFrom {
  date: string;
  startPeriod: number;
  endPeriod: number;
}

/**
 * 课程/课表块。列表来自 `GET /timetable` 的 `days[].slots`（DaySlotDto）：
 *  - `id` 是**模板课程 id**（补课/调课块由后端放在 slotId 里）；补课块没有模板 id
 *  - `slotId === null` 表示这是补课（add）生成的临时块，没有可编辑的模板课
 *  - `movedFrom` 是调课移入时记录的原日期/原节次
 *  - `cancelled` + `reason` 是停课占位
 */
export interface TimetableSlot {
  /** 模板课程 id（写接口用）；补课块没有模板 id，回退为块级 id */
  id: string;
  /**
   * 块级唯一键（后端 DaySlotDto.id）：模板课=课程 id，调课移入/补课块=change:N。
   * 只用于今日高亮等展示键，不能拿来做updateSlot/removeSlot/createChange 的课程 id。
   */
  blockId?: string;
  /** 模板课程 id；补课块为 null */
  slotId?: string | null;
  name: string;
  teacher: string | null;
  location: string | null;
  /** 模板课星期（调课移入块用 movedFrom.date 反推，不是当前显示日） */
  weekday: number;
  startPeriod: number;
  endPeriod: number;
  weekParity: WeekParity | string;
  weekStart?: number;
  weekEnd?: number;
  color: string | null;
  note?: string | null;
  /** 教学楼签到点：新建签到活动时可一键带出 */
  fence?: SlotFence | null;
  /** 停课占位 */
  cancelled?: boolean;
  reason?: string | null;
  /** 调课移入的原日期与节次 */
  movedFrom?: SlotMovedFrom | null;
  /** 生成该块的调整记录 id（swap / add） */
  changeId?: string | null;
  /** 调整标记：当前后端只有 add 会内嵌；兼容旧形状 */
  change?: SlotChangeMark | null;
}

export interface TimetableDay {
  weekday: number;
  /** `YYYY-MM-DD` */
  date: string;
  slots: TimetableSlot[];
}

export interface TimetableWeek {
  classCode: string;
  /** 未配置学期起点时后端返回 null（此时 week 不可用） */
  week: number | null;
  /** 学期起点是否配置过（`PUT /timetable/term` 写过才有）；未配置时后端 week=null、range 退化为本周 */
  termConfigured?: boolean;
  /** 学期起始日 `YYYY-MM-DD`，未配置为 null */
  termStart?: string | null;
  range: { start: string; end: string };
  periods: PeriodTime[];
  days: TimetableDay[];
  changes: ScheduleChange[];
}

export interface TodayCourse extends TimetableSlot {
  periodText: string;
  timeText: string;
  state: SlotState | string;
}

export interface TimetableToday {
  date: string;
  weekday: number;
  week?: number;
  courses: TodayCourse[];
  next: TodayCourse | null;
}

export interface CreateSlotPayload {
  name: string;
  /** 空串的「清空」必须显式传 null：PATCH 里 undefined 表示「不修改」 */
  teacher?: string | null;
  location?: string | null;
  fenceLat?: number | null;
  fenceLng?: number | null;
  fenceRadius?: number | null;
  weekday: number;
  startPeriod: number;
  endPeriod: number;
  weekParity?: WeekParity;
  weekStart?: number;
  weekEnd?: number;
  color?: string;
  note?: string | null;
}

export type UpdateSlotPayload = Partial<CreateSlotPayload>;

export interface CreateChangePayload {
  /** `YYYY-MM-DD` */
  date: string;
  kind: ChangeKind;
  slotId?: string | null;
  payload?: Record<string, unknown> | null;
}

export interface SavePeriodsPayload {
  periods: PeriodTime[];
}

/**
 * `PUT /timetable/term` —— 后端 `putTermSchema` 只有 `classCode?` + `startDate`（`YYYY-MM-DD`），
 * **没有学期名称字段**：学期起点的唯一作用就是换算教学周（`week = floor((date-startDate)/7)+1`）。
 */
export interface SaveTermPayload {
  startDate: string;
}

/** `PUT /timetable/term` 的返回 */
export interface TermResult {
  classCode: string;
  startDate: string;
  termConfigured: boolean;
}
