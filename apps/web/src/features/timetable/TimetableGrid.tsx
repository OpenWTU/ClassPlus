import { Plus } from 'lucide-react';
import { cn } from '@/lib/cn';
import {
  WEEKDAY_LABELS,
  blockBadges,
  blockStateKey,
  courseColorOf,
  courseTint,
  formatMonthDay,
  gridPeriodCount,
  periodRangeText,
  timeRangeText,
} from './meta';
import type { DayBlock, WeekBlockDay } from './meta';
import type { PeriodTime, TimetableWeek } from './types';

export interface TimetableGridProps {
  week: TimetableWeek | undefined;
  /** `buildWeekBlocks(week)` 的结果 */
  dayBlocks: WeekBlockDay[];
  periods: PeriodTime[];
  /** 本周实际要渲染的节数（`gridPeriodCount`） */
  periodCount: number;
  /** 今天 `YYYY-MM-DD`，用于列高亮 */
  todayDate: string;
  /** slotId → `done|ongoing|upcoming`（今日接口给的实时状态，其它天为空） */
  states: Map<string, string>;
  canManage: boolean;
  onEmptyCell: (weekday: number, period: number) => void;
  onBlockClick: (block: DayBlock) => void;
}

const ROW_HEIGHT = '3.5rem';

/**
 * 桌面课表网格：**7 列 × N 节**。
 *
 * 实现方式：一个 CSS Grid（`grid-template-columns: 4.75rem repeat(7, minmax(0,1fr))`），
 * 每个元素都显式给 `gridColumn/gridRow`，所以：
 *  - 第 1 列（节次 + 时间）用 `sticky left-0` 固定在左侧，横向滚动时不动；
 *  - 课程块按 `startPeriod..endPeriod` 跨行（`gridRow: start+1 / end+2`），天然就是块高；
 *  - 空白格是同位置的按钮，先渲染、块后渲染（DOM 靠后在上层），点得到块、点得到空格。
 */
export function TimetableGrid({
  week,
  dayBlocks,
  periods,
  periodCount,
  todayDate,
  states,
  canManage,
  onEmptyCell,
  onBlockClick,
}: TimetableGridProps) {
  const byWeekday = new Map<number, WeekBlockDay>();
  for (const day of dayBlocks) byWeekday.set(day.weekday, day);
  const weekdays = Array.from({ length: 7 }, (_, index) => index + 1);
  const slotCount = gridPeriodCount(week);

  return (
    <div className="hidden overflow-x-auto rounded-card border border-border bg-surface shadow-card md:block">
      <div
        className="grid min-w-[880px]"
        style={{
          gridTemplateColumns: '4.75rem repeat(7, minmax(0, 1fr))',
          gridTemplateRows: `2.75rem repeat(${periodCount}, ${ROW_HEIGHT})`,
        }}
      >
        {/* 左上角 */}
        <div
          className="sticky left-0 z-20 flex items-center justify-center border-b border-r border-border bg-surface text-[11px] text-fg-subtle"
          style={{ gridColumn: 1, gridRow: 1 }}
        >
          节次
        </div>

        {/* 表头：星期 + 日期 */}
        {weekdays.map((weekday) => {
          const day = byWeekday.get(weekday);
          const isToday = day?.date === todayDate;
          return (
            <div
              key={`head-${weekday}`}
              className={cn(
                'flex items-center justify-center gap-1 border-b border-border px-1 text-[12px]',
                weekday < 7 && 'border-r',
                isToday ? 'bg-brand-soft text-brand' : 'bg-surface text-fg-muted',
              )}
              style={{ gridColumn: weekday + 1, gridRow: 1 }}
            >
              <span className="font-medium">{WEEKDAY_LABELS[weekday - 1]}</span>
              {day?.date ? (
                <span className={cn('text-[11px]', isToday ? 'text-brand' : 'text-fg-subtle')}>
                  {formatMonthDay(day.date)}
                </span>
              ) : null}
              {isToday ? <span className="text-[10px] font-semibold">今天</span> : null}
            </div>
          );
        })}

        {/* 节次列 + 空白格 */}
        {Array.from({ length: periodCount }, (_, index) => index + 1).map((period) => {
          const time = periods.find((item) => item.period === period);
          return (
            <div key={`period-label-${period}`} className="contents">
              <div
                className="sticky left-0 z-20 flex flex-col items-center justify-center border-b border-r border-border bg-surface px-1 leading-tight"
                style={{ gridColumn: 1, gridRow: period + 1 }}
              >
                <span className="text-[11px] font-medium text-fg">第 {period} 节</span>
                {time?.startTime ? (
                  <span className="text-[10px] tabular-nums text-fg-subtle">{time.startTime}</span>
                ) : null}
              </div>
              {weekdays.map((weekday) => {
                const day = byWeekday.get(weekday);
                const isToday = day?.date === todayDate;
                return (
                  <div
                    key={`cell-${weekday}-${period}`}
                    className={cn(
                      'border-b border-border p-0.5',
                      weekday < 7 && 'border-r',
                      isToday ? 'bg-surface-2' : 'bg-surface',
                    )}
                    style={{ gridColumn: weekday + 1, gridRow: period + 1 }}
                  >
                    {canManage ? (
                      <button
                        type="button"
                        onClick={() => onEmptyCell(weekday, period)}
                        aria-label={`${WEEKDAY_LABELS[weekday - 1]} 第 ${period} 节加课`}
                        className="group flex size-full items-center justify-center rounded-[6px] border border-dashed border-transparent text-fg-subtle transition-colors hover:border-border-strong hover:bg-surface-hover"
                      >
                        <Plus
                          className="size-3.5 opacity-0 transition-opacity group-hover:opacity-100"
                          aria-hidden
                        />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          );
        })}

        {/* 课程块：覆盖上面的空白格 */}
        {weekdays.map((weekday) => {
          const day = byWeekday.get(weekday);
          const dayIsToday = day?.date === todayDate;
          return (day?.blocks ?? []).map((block) => {
            // 只有「今天」这一列才有进行中/已结束状态；停课/调出块不再显示「上课中」
            const stateEligible = block.mode === 'normal' || block.mode === 'swapped-in';
            const state =
              dayIsToday && stateEligible ? states.get(blockStateKey(block)) : undefined;
            const badges = blockBadges(block);
            const timeText = timeRangeText(periods, block.startPeriod, block.endPeriod);
            const height = Math.max(1, block.endPeriod - block.startPeriod + 1);
            const compact = height < 2;

            return (
              <div
                key={block.key}
                style={{
                  gridColumn: weekday + 1,
                  gridRow: `${block.startPeriod + 1} / ${block.endPeriod + 2}`,
                  marginLeft: block.mode === 'swapped-in' ? '0.375rem' : undefined,
                }}
                className="z-10 p-0.5"
              >
                {canManage ? (
                  <button
                    type="button"
                    onClick={() => onBlockClick(block)}
                    className="block size-full text-left focus-visible:outline-none"
                    aria-label={`${block.name} ${periodRangeText(block.startPeriod, block.endPeriod)}`}
                  >
                    <BlockBody
                      block={block}
                      state={state}
                      compact={compact}
                      badges={badges}
                      timeText={timeText}
                      interactive
                    />
                  </button>
                ) : (
                  <BlockBody
                    block={block}
                    state={state}
                    compact={compact}
                    badges={badges}
                    timeText={timeText}
                    interactive={false}
                  />
                )}
              </div>
            );
          });
        })}
      </div>

      {slotCount > periodCount ? (
        <p className="border-t border-border px-3 py-2 text-[11px] text-fg-subtle">
          有课程超出了当前节次范围（最多 {slotCount} 节），请在「节次时间」里补全。
        </p>
      ) : null}
    </div>
  );
}

function BlockBody({
  block,
  state,
  compact,
  badges,
  timeText,
  interactive,
}: {
  block: DayBlock;
  state: string | undefined;
  compact: boolean;
  badges: string[];
  timeText: string;
  interactive: boolean;
}) {
  const color = courseColorOf(block);
  const cancelled = block.mode === 'cancelled';
  const done = state === 'done';
  const ongoing = state === 'ongoing';

  return (
    <div
      className={cn(
        'relative flex size-full flex-col overflow-hidden rounded-[8px] px-1.5 py-1 leading-tight',
        cancelled
          ? 'border border-dashed border-border-strong bg-surface-2 text-fg-subtle'
          : 'border border-transparent text-fg',
        (block.mode === 'swapped-in' || block.mode === 'makeup') && 'border-dashed',
        !interactive && 'cursor-default',
        interactive && 'transition-[filter] hover:brightness-[0.98]',
        done && 'opacity-55',
      )}
      style={
        cancelled
          ? undefined
          : {
              backgroundColor: courseTint(color, block.mode === 'swapped-out' ? 0.07 : 0.14),
              borderLeftColor: color,
              borderLeftWidth: '3px',
              borderLeftStyle: 'solid',
              ...(block.mode === 'swapped-in' || block.mode === 'makeup'
                ? { borderColor: color, borderStyle: 'dashed' }
                : {}),
            }
      }
    >
      {ongoing ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-[8px] ring-2 ring-brand/55 motion-safe:animate-pulse"
        />
      ) : null}

      <span className={cn('truncate text-[11px] font-semibold', cancelled && 'line-through')}>
        {block.name}
      </span>

      {!compact && block.location ? (
        <span className="truncate text-[10px] text-fg-muted">{block.location}</span>
      ) : null}
      {!compact && block.teacher ? (
        <span className="truncate text-[10px] text-fg-subtle">{block.teacher}</span>
      ) : null}
      {!compact && timeText && !cancelled ? (
        <span className="truncate text-[10px] tabular-nums text-fg-subtle">{timeText}</span>
      ) : null}
      {!compact && block.note && block.mode !== 'normal' ? (
        <span className="line-clamp-2 text-[10px] text-fg-subtle">{block.note}</span>
      ) : null}

      {badges.length > 0 ? (
        <span className="mt-auto flex flex-wrap items-center gap-0.5 pt-0.5">
          {badges.map((badge) => (
            <span
              key={badge}
              className={cn(
                'rounded-[4px] px-1 text-[9px] font-medium leading-[14px]',
                badge === '停课'
                  ? 'bg-surface text-fg-subtle ring-1 ring-border-strong'
                  : badge === '补课'
                    ? 'bg-success-soft text-success'
                    : badge === '调课'
                      ? 'bg-warning-soft text-warning'
                      : 'bg-surface-2 text-fg-subtle',
              )}
            >
              {badge}
            </span>
          ))}
          {ongoing ? (
            <span className="rounded-[4px] bg-brand px-1 text-[9px] font-medium leading-[14px] text-brand-fg">
              上课中
            </span>
          ) : null}
        </span>
      ) : ongoing ? (
        <span className="mt-auto rounded-[4px] bg-brand px-1 text-[9px] font-medium leading-[14px] text-brand-fg">
          上课中
        </span>
      ) : null}
    </div>
  );
}
