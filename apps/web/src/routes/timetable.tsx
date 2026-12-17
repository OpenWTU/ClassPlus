import { useQuery } from '@tanstack/react-query';
import {
  CalendarDays,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Clock,
  MoreHorizontal,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Dropdown, DropdownItem } from '@/components/Dropdown';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { timetableApi } from '@/features/timetable/api';
import { timetableKeys } from '@/features/timetable/keys';
import {
  WEEKDAY_LABELS,
  blockStateKey,
  buildWeekBlocks,
  computeState,
  formatWeekRange,
  gridPeriodCount,
  todayDateString,
} from '@/features/timetable/meta';
import type { DayBlock } from '@/features/timetable/meta';
import { PeriodsDialog } from '@/features/timetable/PeriodsDialog';
import { SlotDialog } from '@/features/timetable/SlotDialog';
import { TermDialog } from '@/features/timetable/TermDialog';
import { TimetableGrid } from '@/features/timetable/TimetableGrid';
import { TimetableMobile } from '@/features/timetable/TimetableMobile';

/**
 * 课表 /timetable
 * ---------------------------------------------------------------
 * 桌面：7 列 × N 节网格（第 1 列节次/时间 sticky 固定），课程块按 color 上色并跨行；
 * 移动：周一~周日 tab + 当天课程卡片。
 * 两块视图共用 `buildWeekBlocks(week)` 的输出（含停课灰虚线块、调课标记、补课块），
 * 今日课程用 `GET /timetable/today` 的 `state` 高亮，拿不到时按节次时间本地兜底。
 * 班委还能在页头开「学期设置」（`PUT /timetable/term`）——教学周次靠它算，不设就退化成本周。
 */
export function TimetablePage() {
  const classCode = useClassCode();
  const { canManage, hasRole, currentWorkspace } = useAuth();
  const canManageTimetable = canManage || hasRole(['class_officer', 'class_admin']);
  const toast = useToast();

  const [weekOffset, setWeekOffset] = useState(0);
  const [baseWeek, setBaseWeek] = useState<number | null>(null);
  const [weekday, setWeekday] = useState<number>(() => {
    const day = new Date().getDay();
    return day === 0 ? 7 : day;
  });
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorBlock, setEditorBlock] = useState<DayBlock | null>(null);
  const [preset, setPreset] = useState<{ weekday: number; startPeriod: number } | null>(null);
  const [periodsOpen, setPeriodsOpen] = useState(false);
  const [termOpen, setTermOpen] = useState(false);

  // 换班回到本周
  useEffect(() => {
    setWeekOffset(0);
    setBaseWeek(null);
  }, [classCode]);

  /**
   * 后端 `week` 只接受 1..30（zod max 30）。不夹住的话在边界继续点上一周/下一周
   * 会发出 week=0 / week=31 的请求，被 400 打回后整页变成「课表加载失败」。
   */
  const weekParamRaw = (baseWeek ?? 1) + weekOffset;
  const weekParam = weekOffset === 0 ? null : Math.min(30, Math.max(1, weekParamRaw));

  const weekQuery = useQuery({
    queryKey: timetableKeys.week(classCode, weekParam),
    queryFn: () => timetableApi.week({ classCode: classCode ?? undefined, week: weekParam ?? undefined }),
    enabled: Boolean(classCode),
  });

  // 首次/回到本周时记住「当前教学周」，上一周/下一周以此基准
  useEffect(() => {
    if (weekParam === null && typeof weekQuery.data?.week === 'number') {
      setBaseWeek(weekQuery.data.week);
    }
  }, [weekParam, weekQuery.data]);
  const todayQuery = useQuery({
    queryKey: timetableKeys.today(classCode),
    queryFn: () => timetableApi.today(classCode ?? undefined),
    enabled: Boolean(classCode),
    staleTime: 60_000,
    // 「上课中 / 已结束」由服务端按当前时间算；不轮询的话页面开着状态永远停在首次加载那一刻
    refetchInterval: 60_000,
  });

  const week = weekQuery.data;
  /**
   * 未配置学期起点时后端 week=null、忽略 week 参数（永远返回本周）：
   * 这时左右翻周没有意义，禁用而不是发一堆最终仍显示本周的请求。
   */
  const canChangeWeek = Boolean(week?.termConfigured) && baseWeek !== null;
  /** 当前展示的教学周（用于判断是否已经到 1 / 30 的边界） */
  const shownWeekNo =
    typeof week?.week === 'number' ? week.week : weekParam !== null ? weekParam : baseWeek;
  const atFirstWeek = shownWeekNo !== null && shownWeekNo <= 1;
  const atLastWeek = shownWeekNo !== null && shownWeekNo >= 30;

  /** `?? []` 每次渲染都会造新数组；包一层 useMemo，下游 useMemo 才会真正生效 */
  const periods = useMemo(() => week?.periods ?? [], [week]);
  const todayDate = todayQuery.data?.date ?? todayDateString();
  const periodCount = useMemo(() => gridPeriodCount(week), [week]);
  const dayBlocks = useMemo(() => (week ? buildWeekBlocks(week) : []), [week]);
  const totalBlocks = dayBlocks.reduce((sum, day) => sum + day.blocks.length, 0);

  /** slotId → done|ongoing|upcoming（今日接口优先，缺的用节次时间本地算） */
  const states = useMemo(() => {
    const map = new Map<string, string>();
    for (const course of todayQuery.data?.courses ?? []) map.set(course.blockId ?? course.id, course.state);
    const todayBucket = dayBlocks.find((day) => day.date === todayDate);
    for (const block of todayBucket?.blocks ?? []) {
      const key = blockStateKey(block);
      if (!key || map.has(key)) continue;
      map.set(key, computeState(periods, block.startPeriod, block.endPeriod));
    }
    return map;
  }, [todayQuery.data, dayBlocks, todayDate, periods]);

  const weekDays = useMemo(
    () => (week?.days ?? []).map((day) => ({ weekday: day.weekday, date: day.date })),
    [week],
  );

  const openCreate = (day: number, period: number) => {
    if (!canManageTimetable) return;
    setEditorBlock(null);
    setPreset({ weekday: day, startPeriod: period });
    setEditorOpen(true);
  };

  const openEdit = (block: DayBlock) => {
    if (!canManageTimetable) return;
    if (!block.slot) {
      toast.info('这是补课/调课块', '撤销对应调整即可移除它，课程本身请点原课程块编辑。');
      return;
    }
    setEditorBlock(block);
    setPreset(null);
    setEditorOpen(true);
  };

  const slotChanges = useMemo(() => {
    const slotId = editorBlock?.slot?.id;
    if (!slotId || !week) return [];
    return week.changes.filter((change) => change.slotId === slotId);
  }, [editorBlock, week]);

  const nextHint = todayQuery.data?.next
    ? `下一节 ${todayQuery.data.next.name}${
        todayQuery.data.next.timeText ? ` · ${todayQuery.data.next.timeText}` : ''
      }${todayQuery.data.next.location ? ` · ${todayQuery.data.next.location}` : ''}`
    : null;

  return (
    <div className="space-y-4">
      <PageHeader
        compact
        title="课表"
        description={`${currentWorkspace?.name ?? '未选择班级'}${
          week
            ? week.week !== null
              ? ` · 第 ${week.week} 周（${formatWeekRange(week.range)}）`
              : ` · 未设置学期，按本周显示（${formatWeekRange(week.range)}）`
            : ''
        }`}
        actions={
          <>
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="上一周"
                disabled={!canChangeWeek || atFirstWeek}
                onClick={() => setWeekOffset((offset) => offset - 1)}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={weekOffset === 0}
                onClick={() => setWeekOffset(0)}
              >
                回到本周
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="下一周"
                disabled={!canChangeWeek || atLastWeek}
                onClick={() => setWeekOffset((offset) => offset + 1)}
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
            {canManageTimetable ? (
              <>
                {/*
                  窄屏收进「更多」。

                  原来四个动作（学期设置 / 节次时间 / 加课）+ 周导航在 320px 上
                  总宽约 500px，页头被挤成两行按钮 + 一行描述，首屏近 1/3 是控件。
                  这里 <sm 只留周导航 + 一个「更多」入口，三项收进下拉；
                  ≥sm 恢复成并排的三个按钮（桌面观感不变）。
                */}
                <Dropdown
                  className="sm:hidden"
                  align="right"
                  widthClass="w-40"
                  trigger={({ toggle: t }) => (
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="更多课表操作"
                      onClick={t}
                    >
                      <MoreHorizontal className="size-4" />
                    </Button>
                  )}
                >
                  {({ close }) => (
                    <>
                      <DropdownItem
                        icon={<CalendarDays className="size-4" />}
                        onClick={() => {
                          close();
                          setTermOpen(true);
                        }}
                      >
                        {week?.termConfigured ? '学期设置' : '设置学期'}
                      </DropdownItem>
                      <DropdownItem
                        icon={<Clock className="size-4" />}
                        onClick={() => {
                          close();
                          setPeriodsOpen(true);
                        }}
                      >
                        节次时间
                      </DropdownItem>
                      <DropdownItem
                        icon={<CalendarPlus className="size-4" />}
                        onClick={() => {
                          close();
                          openCreate(weekday, 1);
                        }}
                      >
                        加课
                      </DropdownItem>
                    </>
                  )}
                </Dropdown>
                <Button
                  variant="outline"
                  leftIcon={<CalendarDays className="size-4" />}
                  onClick={() => setTermOpen(true)}
                  className="hidden sm:inline-flex"
                >
                  {week?.termConfigured ? '学期设置' : '设置学期'}
                </Button>
                <Button
                  variant="outline"
                  leftIcon={<Clock className="size-4" />}
                  onClick={() => setPeriodsOpen(true)}
                  className="hidden sm:inline-flex"
                >
                  节次时间
                </Button>
                <Button
                  leftIcon={<CalendarPlus className="size-4" />}
                  onClick={() => openCreate(weekday, 1)}
                  className="hidden sm:inline-flex"
                >
                  加课
                </Button>
              </>
            ) : null}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={weekOffset === 0 ? 'brand' : 'outline'} dot={weekOffset === 0}>
          {week ? (week.week !== null ? `第 ${week.week} 周` : '未设学期') : '第 — 周'}
        </Badge>
        {week ? <span className="text-[12px] text-fg-subtle">{formatWeekRange(week.range)}</span> : null}
        {weekOffset !== 0 ? (
          <span className="text-[12px] text-fg-subtle">（查看其它周，点「回到本周」回来）</span>
        ) : null}
        {nextHint ? (
          <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-1 text-[11px] text-accent">
            <Clock className="size-3" aria-hidden />
            {nextHint}
          </span>
        ) : null}
      </div>

      {!classCode ? (
        <Card>
          <EmptyState
            icon={<CalendarDays className="size-5" />}
            title="还没有选择班级"
            description="在右上角切换到一个班级工作区后，就能看到该班的课表了。"
          />
        </Card>
      ) : weekQuery.isError ? (
        <Card className="flex flex-col items-center gap-2 py-10 text-center">
          <p className="text-[13px] font-medium text-fg">课表加载失败</p>
          <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(weekQuery.error)}</p>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="size-3.5" />}
            onClick={() => void weekQuery.refetch()}
          >
            重试
          </Button>
        </Card>
      ) : weekQuery.isLoading ? (
        <Card className="space-y-3">
          <Skeleton className="h-8 w-1/3" />
          <div className="grid grid-cols-7 gap-1.5">
            {Array.from({ length: 14 }).map((_, index) => (
              <Skeleton key={index} className="h-14" />
            ))}
          </div>
        </Card>
      ) : totalBlocks === 0 && !canManageTimetable ? (
        <Card>
          <EmptyState
            icon={<CalendarDays className="size-5" />}
            title={weekOffset === 0 ? '本周还没有排课' : '这周没有课'}
            description="课表由班委维护，排好后会显示在这里；可以左右切换周次看看。"
            action={
              weekOffset !== 0 ? (
                <Button size="sm" variant="outline" onClick={() => setWeekOffset(0)}>
                  回到本周
                </Button>
              ) : null
            }
          />
        </Card>
      ) : (
        <>
          {totalBlocks === 0 ? (
            <p className="rounded-[10px] border border-dashed border-border-strong bg-surface-2 px-3 py-2 text-[12px] text-fg-muted">
              这周还没有课。点任意空白格加课，或者先在「节次时间」里把作息时间设好。
            </p>
          ) : null}

          <TimetableGrid
            week={week}
            dayBlocks={dayBlocks}
            periods={periods}
            periodCount={periodCount}
            todayDate={todayDate}
            states={states}
            canManage={canManageTimetable}
            onEmptyCell={openCreate}
            onBlockClick={openEdit}
          />

          <TimetableMobile
            dayBlocks={dayBlocks}
            periods={periods}
            todayDate={todayDate}
            weekday={weekday}
            onSelectWeekday={setWeekday}
            states={states}
            canManage={canManageTimetable}
            onBlockClick={openEdit}
            onAddForDay={(day) => openCreate(day, 1)}
          />

          <p className="text-[11px] text-fg-subtle">
            <span className="hidden md:inline">
              {canManageTimetable
                ? '提示：点空白格加课，点课程块编辑/删除；停课与调课在课程块里的「本周调整」处理。'
                : '课表由班委维护；点课程块可以看到完整信息。'}
            </span>
            <span className="md:hidden">
              {canManageTimetable
                ? '提示：点课程卡片编辑/删除；停课与调课在卡片里的「本周调整」处理。'
                : `${WEEKDAY_LABELS[weekday - 1]}共 ${
                    dayBlocks.find((day) => day.weekday === weekday)?.blocks.length ?? 0
                  } 节课。`}
            </span>
          </p>
        </>
      )}

      <SlotDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        classCode={classCode}
        block={editorBlock}
        preset={preset}
        slotChanges={slotChanges}
        weekDays={weekDays}
        maxPeriod={14}
        onSaved={() => {
          setEditorBlock(null);
          setPreset(null);
        }}
      />

      <PeriodsDialog
        open={periodsOpen}
        onOpenChange={setPeriodsOpen}
        classCode={classCode}
        periods={periods}
        minPeriods={periodCount}
      />

      <TermDialog
        open={termOpen}
        onOpenChange={setTermOpen}
        classCode={classCode}
        termStart={week?.termStart ?? null}
        currentWeek={week?.week ?? null}
      />
    </div>
  );
}
