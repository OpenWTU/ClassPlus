/**
 * 课表域展示口径：星期/节次文案、课程配色、周视图「块」的构建（含停课/调课/补课覆盖）。
 * 纯函数，不引 React —— 桌面网格与移动列表共用同一份 buildWeekBlocks 结果。
 */

import type { PeriodTime, ScheduleChange, TimetableSlot, TimetableWeek } from './types';

export const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;
export const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日'] as const;

/** 课程块颜色候选（与主题 brand 同族的学院蓝打头，其余为可读性调过的深色） */
export const COURSE_COLORS = [
  '#1D4ED8',
  '#0EA5E9',
  '#0F766E',
  '#7C3AED',
  '#B45309',
  '#BE123C',
  '#4338CA',
  '#15803D',
] as const;

export const DEFAULT_COURSE_COLOR = COURSE_COLORS[0];

export const WEEK_PARITY_META: Record<string, { label: string }> = {
  all: { label: '每周' },
  odd: { label: '单周' },
  even: { label: '双周' },
};

/* -------------------------------------------------------------------------- */
/* 颜色                                                                        */
/* -------------------------------------------------------------------------- */

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const value = hex.trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (!match) return null;
  let digits = match[1]!;
  if (digits.length === 3) {
    digits = digits
      .split('')
      .map((c) => c + c)
      .join('');
  }
  return {
    r: Number.parseInt(digits.slice(0, 2), 16),
    g: Number.parseInt(digits.slice(2, 4), 16),
    b: Number.parseInt(digits.slice(4, 6), 16),
  };
}

/** 安全取课程色：非法/缺省回落到品牌蓝 */
export function courseColor(color: string | null | undefined): string {
  if (color && hexToRgb(color)) return color.trim();
  return DEFAULT_COURSE_COLOR;
}

/**
 * 按「课程身份」取色：课程自带 `color` 就用它，没有就**按名称稳定散列**到调色板。
 *
 * 为什么需要这个兜底：库里绝大多数 `timetable_slot.color` 是 NULL（旧数据没录），
 * 而 `courseColor(null)` 恒定返回 `COURSE_COLORS[0]` —— 于是整张周视图
 * 五六门课全是同一块蓝，块与块的边界只能靠 3px 左边线和细分隔辨认，
 * 「按 color 上色」这个设计等于没生效（截图里 5 门课颜色完全一样）。
 *
 * 用 `name + teacher` 做键而不是 `slotId`：同一门课在不同时段应当同色，
 * 换个 id 就跳色反而更乱。散列只求稳定，不需要均匀 —— djb2 足够。
 */
/** djb2：只求稳定，不求均匀 */
function hashKey(key: string): number {
  let hash = 5381;
  for (let i = 0; i < key.length; i += 1) hash = ((hash << 5) + hash + key.charCodeAt(i)) | 0;
  return hash;
}

export function courseColorOf(block: {
  name: string;
  teacher?: string | null;
  color?: string | null;
}): string {
  if (block.color && hexToRgb(block.color)) return block.color.trim();
  return COURSE_COLORS[Math.abs(hashKey(courseKey(block.name, block.teacher))) % COURSE_COLORS.length];
}

/** 课程的浅色底：同色 14% 透明度（暗色下也能透出背景，不需要单独 token） */
export function courseTint(color: string | null | undefined, alpha = 0.14): string {
  const rgb = hexToRgb(courseColor(color));
  if (!rgb) return 'transparent';
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

/* -------------------------------------------------------------------------- */
/* 日期 / 节次                                                                 */
/* -------------------------------------------------------------------------- */

/** `YYYY-MM-DD` → 本地 Date（避免 `new Date('2026-12-01')` 的 UTC 偏移） */
export function parseDateOnly(value: string | null | undefined): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (match) {
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const fallback = new Date(value);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

/** 本地今天 `YYYY-MM-DD` */
export function todayDateString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** `12-01` */
export function formatMonthDay(value: string | null | undefined): string {
  const date = parseDateOnly(value);
  if (!date) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `12-01 ~ 12-07` */
export function formatWeekRange(range: { start: string; end: string } | null | undefined): string {
  if (!range?.start) return '';
  return `${formatMonthDay(range.start)} ~ ${formatMonthDay(range.end)}`;
}

/** `第 1-2 节` */
export function periodRangeText(start: number, end: number): string {
  return start === end ? `第 ${start} 节` : `第 ${start}-${end} 节`;
}

/** 用节次时间表拼出 `08:00-09:40`；缺时间表就返回空串 */
export function timeRangeText(
  periods: PeriodTime[],
  startPeriod: number,
  endPeriod: number,
): string {
  const start = periods.find((item) => item.period === startPeriod);
  const end = periods.find((item) => item.period === endPeriod);
  if (!start?.startTime || !end?.endTime) return '';
  return `${start.startTime}-${end.endTime}`;
}

/* -------------------------------------------------------------------------- */
/* 周视图：把「课程 + 调整」摊平成可直接渲染的块                                */
/* -------------------------------------------------------------------------- */

export type BlockMode = 'normal' | 'cancelled' | 'swapped-out' | 'swapped-in' | 'makeup';

export interface DayBlock {
  /** React key */
  key: string;
  /** 关联的课程（补课块可能没有） */
  slotId: string | null;
  name: string;
  teacher: string | null;
  location: string | null;
  color: string | null;
  startPeriod: number;
  endPeriod: number;
  mode: BlockMode;
  /** 停课原因 / 调课去向 等提示文案 */
  note: string | null;
  changeId: string | null;
  /** 原课（编辑用）；补课块为 null */
  slot: TimetableSlot | null;
  change: ScheduleChange | null;
}

export interface WeekBlockDay {
  weekday: number;
  date: string;
  blocks: DayBlock[];
}

function payloadString(payload: Record<string, unknown> | null, key: string): string | null {
  const value = payload?.[key];
  return typeof value === 'string' && value ? value : null;
}

function payloadNumber(payload: Record<string, unknown> | null, key: string): number | null {
  const value = payload?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 取某天的调整：优先按 `date + slotId` 精确匹配，其次只按 slotId（后端可能给整周） */
function findChange(
  changes: ScheduleChange[],
  date: string,
  slotId: string,
): ScheduleChange | null {
  const exact = changes.find((item) => item.slotId === slotId && item.date === date);
  if (exact) return exact;
  return null;
}

/**
 * 把一周的 `days` + `changes` 合成「每天若干块」。
 *
 * 当前后端 `GET /timetable` 的 `days[].slots` 已经是 DaySlotDto 日视图：
 *  - 停课：`cancelled=true` + `reason`
 *  - 调课移入：`movedFrom={date,startPeriod,endPeriod}`（原日期不再出现模板课）
 *  - 补课：`slotId=null` + `change={kind:'add',changeId}`
 * 所以这里以 `days[].slots` 为准，只把顶层 `changes` 当详情（停课原因、撤销入口）。
 * 兼容旧形状的分支（slot.change.kind=cancel/swap、顶层 add 不在 days 里）保留作兜底。
 */
/**
 * 今日高亮用的块级键：与后端 DaySlotDto.id 同口径。
 * 模板课/调课移入用 slot.blockId（后端块级 id），补课块用 change:<id>。
 */
export function blockStateKey(block: { slot?: { id: string; blockId?: string } | null; changeId?: string | null; key: string }): string {
  if (block.slot?.blockId) return block.slot.blockId;
  if (block.slot?.id) return block.slot.id;
  if (block.changeId) return `change:${block.changeId}`;
  return block.key;
}

export function buildWeekBlocks(week: TimetableWeek): WeekBlockDay[] {
  const changes = week.changes ?? [];
  const dayMap = new Map<number, WeekBlockDay>();
  for (const day of week.days ?? []) {
    dayMap.set(day.weekday, { weekday: day.weekday, date: day.date, blocks: [] });
  }

  const inWeek = (date: string) =>
    Boolean(week.range?.start && week.range?.end && date >= week.range.start && date <= week.range.end);

  const weekdayOfDate = (date: string): number | null => {
    const parsed = parseDateOnly(date);
    if (!parsed) return null;
    const day = parsed.getDay();
    return day === 0 ? 7 : day;
  };

  // 已消费的 change id，避免顶层 changes 与内嵌 change 重复渲染
  const consumed = new Set<string>();

  for (const day of week.days ?? []) {
    const target = dayMap.get(day.weekday);
    if (!target) continue;

    for (const slot of day.slots ?? []) {
      const templateId = slot.slotId ?? slot.id;
      const embeddedId = slot.change?.id ?? null;
      const change =
        (embeddedId ? changes.find((item) => item.id === embeddedId) : undefined) ??
        findChange(changes, day.date, templateId);

      // 补课块：后端已经把 add 的课程放进 days[].slots，没有模板课可编辑
      if (slot.change?.kind === 'add' || slot.slotId === null) {
        const changeId = slot.changeId ?? slot.change?.changeId ?? null;
        if (changeId) consumed.add(changeId);
        const addChange = changeId ? (changes.find((item) => item.id === changeId) ?? null) : null;
        target.blocks.push({
          key: `add-${changeId ?? slot.id}`,
          slotId: null,
          name: slot.name,
          teacher: slot.teacher,
          location: slot.location,
          color: slot.color,
          startPeriod: slot.startPeriod,
          endPeriod: slot.endPeriod,
          mode: 'makeup',
          note: payloadString(addChange?.payload ?? null, 'reason') ?? slot.reason ?? '补课',
          changeId,
          slot: null,
          change: addChange ?? change,
        });
        if (change) consumed.add(change.id);
        continue;
      }

      // 停课占位（或旧形状里内嵌的 cancel）
      if (slot.cancelled || slot.change?.kind === 'cancel' || change?.kind === 'cancel') {
        if (change) consumed.add(change.id);
        target.blocks.push({
          key: `cancel-${change?.id ?? slot.changeId ?? slot.id}-${templateId}`,
          slotId: templateId,
          name: slot.name,
          teacher: slot.teacher,
          location: slot.location,
          color: slot.color,
          startPeriod: slot.startPeriod,
          endPeriod: slot.endPeriod,
          mode: 'cancelled',
          note: slot.reason ?? payloadString(change?.payload ?? null, 'reason') ?? '停课',
          changeId: change?.id ?? slot.changeId ?? null,
          slot,
          change: change ?? null,
        });
        continue;
      }

      // 调课移入：后端用 movedFrom 标明原日期与原节次（目标日期可能跨周）
      if (slot.movedFrom) {
        const fromWeekday = weekdayOfDate(slot.movedFrom.date) ?? slot.weekday;
        const swap =
          change?.kind === 'swap'
            ? change
            : (changes.find(
                (item) =>
                  item.kind === 'swap' &&
                  item.slotId === templateId &&
                  payloadString(item.payload, 'toDate') === day.date,
              ) ?? null);
        if (swap) consumed.add(swap.id);
        target.blocks.push({
          key: `swap-in-${slot.changeId ?? swap?.id ?? slot.id}`,
          slotId: templateId,
          name: slot.name,
          teacher: slot.teacher,
          location: slot.location,
          color: slot.color,
          startPeriod: slot.startPeriod,
          endPeriod: slot.endPeriod,
          mode: 'swapped-in',
          note: `调课自 ${WEEKDAY_LABELS[fromWeekday - 1] ?? ''} ${formatMonthDay(slot.movedFrom.date)}`,
          changeId: slot.changeId ?? swap?.id ?? null,
          slot,
          change: swap,
        });
        continue;
      }

      // 旧形状：swap 标在原日期模板课上，目标日在周内再合成移入块
      if (change && change.kind === 'swap') {
        consumed.add(change.id);
        const toDate = payloadString(change.payload, 'toDate');
        target.blocks.push({
          key: `swap-out-${change.id}-${templateId}`,
          slotId: templateId,
          name: slot.name,
          teacher: slot.teacher,
          location: slot.location,
          color: slot.color,
          startPeriod: slot.startPeriod,
          endPeriod: slot.endPeriod,
          mode: 'swapped-out',
          note: toDate ? `调至 ${formatMonthDay(toDate)}` : '调课',
          changeId: change.id,
          slot,
          change,
        });

        if (toDate && inWeek(toDate)) {
          const weekday = weekdayOfDate(toDate);
          const bucket = weekday ? dayMap.get(weekday) : null;
          if (bucket && weekday) {
            bucket.blocks.push({
              key: `swap-in-${change.id}-${templateId}`,
              slotId: templateId,
              name: slot.name,
              teacher: slot.teacher,
              location: slot.location,
              color: slot.color,
              startPeriod: payloadNumber(change.payload, 'toStartPeriod') ?? slot.startPeriod,
              endPeriod: payloadNumber(change.payload, 'toEndPeriod') ?? slot.endPeriod,
              mode: 'swapped-in',
              note: `调课自 ${WEEKDAY_LABELS[day.weekday - 1] ?? ''} ${formatMonthDay(day.date)}`,
              changeId: change.id,
              slot,
              change,
            });
          }
        }
        continue;
      }

      // 普通课程
      target.blocks.push({
        key: `slot-${templateId}-${day.date}`,
        slotId: templateId,
        name: slot.name,
        teacher: slot.teacher,
        location: slot.location,
        color: slot.color,
        startPeriod: slot.startPeriod,
        endPeriod: slot.endPeriod,
        mode: 'normal',
        note: slot.note ?? null,
        changeId: change?.id ?? null,
        slot,
        change: change ?? null,
      });
    }
  }

  // 兜底：顶层 add 未出现在 days[].slots 时（旧形状）单独合成
  for (const change of changes) {
    if (consumed.has(change.id) || change.kind !== 'add') continue;
    const weekday = weekdayOfDate(change.date);
    const bucket = weekday ? dayMap.get(weekday) : null;
    if (!bucket || !weekday) continue;
    const payload = change.payload;
    bucket.blocks.push({
      key: `add-${change.id}`,
      slotId: change.slotId,
      name: payloadString(payload, 'name') ?? payloadString(payload, 'courseName') ?? '补课',
      teacher: payloadString(payload, 'teacher'),
      location: payloadString(payload, 'location'),
      color: payloadString(payload, 'color'),
      startPeriod: payloadNumber(payload, 'startPeriod') ?? 1,
      endPeriod: payloadNumber(payload, 'endPeriod') ?? payloadNumber(payload, 'startPeriod') ?? 1,
      mode: 'makeup',
      note: payloadString(payload, 'reason') ?? '补课',
      changeId: change.id,
      slot: null,
      change,
    });
    consumed.add(change.id);
  }

  for (const day of dayMap.values()) {
    day.blocks.sort((a, b) => a.startPeriod - b.startPeriod || a.name.localeCompare(b.name));
  }
  const days = [...dayMap.values()].sort((a, b) => a.weekday - b.weekday);
  assignWeekColors(days);
  return days;
}

/** 课程身份键：同名同老师视为同一门课（跨周多时段同色） */
function courseKey(name: string, teacher: string | null | undefined): string {
  return `${name}|${teacher ?? ''}`;
}

/**
 * 给整周没有 `color` 的课块分配调色板颜色，**保证同一屏内不撞色**。
 *
 * 为什么不是纯散列：调色板只有 8 色，`hash(name|teacher) % 8` 在 5 门课的
 * 周视图里就撞了（形势与政策 和 体育（板块） 撞成同一块蓝紫），
 * 而"颜色区分课程"正是这个字段的全部意义。
 *
 * 做法：按 `name|teacher` 排序后逐个取色，散列出起点，
 * 被占了就线性探测下一个空位 —— 课程数 ≤ 调色板时一定两两不同；
 * 超过调色板容量才允许复用。排序是为了脱离接口返回顺序，结果稳定可复现。
 */
function assignWeekColors(days: WeekBlockDay[]): void {
  const palette: string[] = [...COURSE_COLORS];
  const allKeys = new Set<string>();
  const explicit = new Map<string, string>();

  for (const day of days) {
    for (const block of day.blocks) {
      const key = courseKey(block.name, block.teacher);
      allKeys.add(key);
      if (!explicit.has(key) && block.color && hexToRgb(block.color)) {
        explicit.set(key, block.color.trim());
      }
    }
  }
  if (allKeys.size === 0) return;

  const taken = new Set<number>();
  const chosen = new Map<string, string>();

  /*
    显式 color 先占位。

    但**不只是尊重** —— 库里已经有「两门课都是 #1D4ED8」的数据：
    旧版 SlotDialog 的取色预填是 `courseColor(block.color)`，
    没颜色的课一律预填成调色板第 0 色，用户只要打开编辑框点一次保存，
    这门课就被永久钉死在蓝色上，于是形势与政策 和 大学英语 都成了 #1D4ED8。
    两个色块一样，色相区分就失效了，所以这里也去重：按 key 排序先到先得，
    后来者落到下一个空位。数据不动，只改这一屏的呈现。
  */
  for (const key of [...explicit.keys()].sort()) {
    const idx = palette.indexOf(explicit.get(key) ?? '');
    if (idx >= 0 && !taken.has(idx)) {
      taken.add(idx);
      chosen.set(key, palette[idx]);
    }
  }

  // 其余（没有 color 的 + 撞车被挤下来的）按排序散列取起点，线性探测避让
  for (const key of [...allKeys].sort()) {
    if (chosen.has(key)) continue;
    let idx = Math.abs(hashKey(key)) % palette.length;
    let step = 0;
    while (taken.has(idx) && step < palette.length) {
      idx = (idx + 1) % palette.length;
      step += 1;
    }
    taken.add(idx);
    chosen.set(key, palette[idx]);
  }

  for (const day of days) {
    for (const block of day.blocks) {
      const color = chosen.get(courseKey(block.name, block.teacher));
      if (color) block.color = color;
    }
  }
}


/** 网格需要的总节数：时间表长度 / 最晚结束节次 / 至少 10 节 */
export function gridPeriodCount(week: TimetableWeek | undefined): number {
  const fromPeriods = week?.periods.length ?? 0;
  let fromSlots = 0;
  for (const day of week?.days ?? []) {
    for (const slot of day.slots ?? []) {
      if (slot.endPeriod > fromSlots) fromSlots = slot.endPeriod;
    }
  }
  for (const change of week?.changes ?? []) {
    const end = payloadNumber(change.payload, 'toEndPeriod') ?? payloadNumber(change.payload, 'endPeriod');
    if (end && end > fromSlots) fromSlots = end;
  }
  return Math.min(14, Math.max(10, fromPeriods, fromSlots));
}

/** 课程状态（今日接口没给 state 时，用节次时间本地兜底） */
export function computeState(
  periods: PeriodTime[],
  startPeriod: number,
  endPeriod: number,
  now = new Date(),
): 'done' | 'ongoing' | 'upcoming' {
  const start = periods.find((item) => item.period === startPeriod);
  const end = periods.find((item) => item.period === endPeriod);
  if (!start?.startTime || !end?.endTime) return 'upcoming';
  const toMinutes = (value: string): number | null => {
    const match = /^(\d{1,2}):(\d{2})/.exec(value);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const startMinutes = toMinutes(start.startTime);
  const endMinutes = toMinutes(end.endTime);
  if (startMinutes === null || endMinutes === null) return 'upcoming';
  const current = now.getHours() * 60 + now.getMinutes();
  // 与后端 slotState 同口径：到结束时刻即算已结束（nowMinutes >= end）
  if (current >= endMinutes) return 'done';
  if (current >= startMinutes) return 'ongoing';
  return 'upcoming';
}

/** 块上要显示的小标签（调课 / 补课 / 停课 / 单双周） */
export function blockBadges(block: DayBlock): string[] {
  const badges: string[] = [];
  if (block.mode === 'cancelled') badges.push('停课');
  if (block.mode === 'swapped-out') badges.push('调课');
  if (block.mode === 'swapped-in') badges.push('调课');
  if (block.mode === 'makeup') badges.push('补课');
  const parity = block.slot?.weekParity;
  if (parity === 'odd') badges.push('单周');
  if (parity === 'even') badges.push('双周');
  return badges;
}
