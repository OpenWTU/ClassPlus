import { CalendarPlus, MapPin, Plus, User } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/cn';
import {
  WEEKDAY_LABELS,
  WEEKDAY_SHORT,
  blockBadges,
  courseColorOf,
  formatMonthDay,
  periodRangeText,
  timeRangeText,
  blockStateKey,
} from './meta';
import type { DayBlock, WeekBlockDay } from './meta';
import type { PeriodTime } from './types';

export interface TimetableMobileProps {
  dayBlocks: WeekBlockDay[];
  periods: PeriodTime[];
  todayDate: string;
  /** 当前选中的星期（1..7） */
  weekday: number;
  onSelectWeekday: (weekday: number) => void;
  /** slotId → done|ongoing|upcoming */
  states: Map<string, string>;
  canManage: boolean;
  onBlockClick: (block: DayBlock) => void;
  /** 班委：给这一天加课（默认第 1 节，打开后可改） */
  onAddForDay: (weekday: number) => void;
}

/**
 * 移动端课表：周一~周日切换 + 当天课程卡片列表。
 * 与桌面网格共用 `buildWeekBlocks` 的结果，保证两块视图永远一致。
 */
export function TimetableMobile({
  dayBlocks,
  periods,
  todayDate,
  weekday,
  onSelectWeekday,
  states,
  canManage,
  onBlockClick,
  onAddForDay,
}: TimetableMobileProps) {
  const map = new Map<number, WeekBlockDay>();
  for (const day of dayBlocks) map.set(day.weekday, day);
  const current = map.get(weekday);
  const blocks = current?.blocks ?? [];
  const isToday = current?.date === todayDate;

  return (
    <div className="space-y-3 md:hidden">
      {/* 星期切换（触控 ≥44px） */}
      <div className="grid grid-cols-7 gap-1" role="tablist" aria-label="按天切换课表">
        {Array.from({ length: 7 }, (_, index) => index + 1).map((day) => {
          const info = map.get(day);
          const today = info?.date === todayDate;
          const active = day === weekday;
          const count = info?.blocks.length ?? 0;
          return (
            <button
              key={day}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelectWeekday(day)}
              className={cn(
                'flex h-11 flex-col items-center justify-center rounded-[10px] border text-[11px] leading-tight transition-colors',
                active
                  ? 'border-brand bg-brand-soft text-brand'
                  : 'border-border bg-surface text-fg-muted hover:bg-surface-hover',
                today && !active && 'border-brand/40',
              )}
            >
              <span className="font-medium">周{WEEKDAY_SHORT[day - 1]}</span>
              <span className={cn('text-[10px] tabular-nums', active ? 'text-brand' : 'text-fg-subtle')}>
                {info?.date ? formatMonthDay(info.date) : '—'}
              </span>
              <span
                aria-hidden
                className={cn(
                  'mt-0.5 size-1 rounded-full',
                  count > 0 ? (active ? 'bg-brand' : 'bg-fg-subtle') : 'bg-transparent',
                )}
              />
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-2 px-0.5">
        <p className="text-[13px] font-medium text-fg">
          {WEEKDAY_LABELS[weekday - 1]}
          {current?.date ? ` · ${formatMonthDay(current.date)}` : ''}
          {isToday ? <span className="ml-1 text-[11px] font-semibold text-brand">今天</span> : null}
        </p>
        <span className="text-[11px] text-fg-subtle">{blocks.length} 节课</span>
      </div>

      {blocks.length === 0 ? (
        <div className="rounded-card border border-border bg-surface shadow-card">
          <EmptyState
            size="sm"
            icon={<CalendarPlus className="size-4" />}
            title={`${WEEKDAY_LABELS[weekday - 1]}没有课`}
            description={canManage ? '点下面的按钮给这一天排课。' : '好好休息，或者看看别的日子。'}
            action={
              canManage ? (
                <Button size="sm" leftIcon={<Plus className="size-4" />} onClick={() => onAddForDay(weekday)}>
                  加一节课
                </Button>
              ) : null
            }
          />
        </div>
      ) : (
        <ul className="space-y-2">
          {blocks.map((block) => (
            <li key={block.key}>
              <MobileBlockCard
                block={block}
                periods={periods}
                state={
                  isToday &&
                  (block.mode === 'normal' || block.mode === 'swapped-in')
                    ? states.get(blockStateKey(block))
                    : undefined
                }
                canManage={canManage}
                onClick={() => onBlockClick(block)}
              />
            </li>
          ))}
        </ul>
      )}

      {canManage && blocks.length > 0 ? (
        <Button
          variant="outline"
          block
          leftIcon={<Plus className="size-4" />}
          onClick={() => onAddForDay(weekday)}
        >
          给{WEEKDAY_LABELS[weekday - 1]}加课
        </Button>
      ) : null}
    </div>
  );
}

function MobileBlockCard({
  block,
  periods,
  state,
  canManage,
  onClick,
}: {
  block: DayBlock;
  periods: PeriodTime[];
  state: string | undefined;
  canManage: boolean;
  onClick: () => void;
}) {
  const color = courseColorOf(block);
  const cancelled = block.mode === 'cancelled';
  const badges = blockBadges(block);
  const timeText = timeRangeText(periods, block.startPeriod, block.endPeriod);
  const ongoing = state === 'ongoing';
  const done = state === 'done';

  const body = (
    <div
      className={cn(
        'flex gap-2.5 rounded-card border bg-surface p-3 text-left shadow-card',
        cancelled ? 'border-dashed border-border-strong bg-surface-2' : 'border-border',
        ongoing && 'ring-2 ring-brand/45',
        done && 'opacity-60',
      )}
    >
      <span
        aria-hidden
        className={cn('mt-0.5 w-1 shrink-0 rounded-full', cancelled && 'border border-dashed')}
        style={cancelled ? undefined : { backgroundColor: color }}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <p className={cn('min-w-0 flex-1 text-[14px] font-semibold text-fg', cancelled && 'line-through')}>
            {block.name}
          </p>
          <span className="shrink-0 text-[11px] tabular-nums text-fg-muted">
            {periodRangeText(block.startPeriod, block.endPeriod)}
          </span>
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-fg-subtle">
          {timeText ? <span className="tabular-nums">{timeText}</span> : null}
          {block.location ? (
            <span className="inline-flex items-center gap-0.5">
              <MapPin className="size-3" aria-hidden />
              {block.location}
            </span>
          ) : null}
          {block.teacher ? (
            <span className="inline-flex items-center gap-0.5">
              <User className="size-3" aria-hidden />
              {block.teacher}
            </span>
          ) : null}
        </div>

        {block.note ? <p className="mt-1 text-[11px] text-fg-muted">{block.note}</p> : null}

        {badges.length > 0 || ongoing ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {badges.map((badge) => (
              <span
                key={badge}
                className={cn(
                  'rounded-[4px] px-1.5 py-0.5 text-[10px] font-medium',
                  badge === '停课'
                    ? 'bg-surface-2 text-fg-subtle ring-1 ring-border-strong'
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
              <span className="rounded-[4px] bg-brand px-1.5 py-0.5 text-[10px] font-medium text-brand-fg motion-safe:animate-pulse">
                上课中
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );

  if (!canManage) return body;

  return (
    <button
      type="button"
      onClick={onClick}
      className="block w-full rounded-card text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/45 focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
      aria-label={`编辑 ${block.name}`}
    >
      {body}
    </button>
  );
}

/** 移动端顶部提示条（下一节课），由路由决定是否渲染 */
export function NextCourseHint({ text }: { text: string }) {
  return (
    <p className="rounded-[10px] border border-brand/25 bg-brand-soft px-3 py-2 text-[12px] text-brand">
      {text}
    </p>
  );
}
