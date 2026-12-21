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
import {
  Badge,
  Button,
  Card,
  EmptyState,
  FilterBar,
  InlineNotice,
  PageContainer,
  Skeleton,
  useToast,
} from '@/components/ui';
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
import { IcsSubscribeDialog } from '@/features/timetable/IcsSubscribeDialog';
import { TermDialog } from '@/features/timetable/TermDialog';
import { TimetableGrid } from '@/features/timetable/TimetableGrid';
import { TimetableMobile } from '@/features/timetable/TimetableMobile';
import { errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { caps } from '@/lib/capability';
import { formatCacheAge, loadOfflineCache, saveOfflineCache } from '@/lib/offline-cache';
import type { TimetableWeek } from '@/features/timetable/types';

/** 课表 `/timetable`（全端响应式重构版） */
export function TimetablePage() {
  const classCode = useClassCode();
  const { user, canManage, hasRole, currentWorkspace } = useAuth();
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
  const [icsOpen, setIcsOpen] = useState(false);

  useEffect(() => {
    setWeekOffset(0);
    setBaseWeek(null);
  }, [classCode]);

  const weekParamRaw = (baseWeek ?? 1) + weekOffset;
  const weekParam = weekOffset === 0 ? null : Math.min(30, Math.max(1, weekParamRaw));

  const weekQuery = useQuery({
    queryKey: timetableKeys.week(classCode, weekParam),
    queryFn: () =>
      timetableApi.week({ classCode: classCode ?? undefined, week: weekParam ?? undefined }),
    enabled: Boolean(classCode),
  });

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
    refetchInterval: 60_000,
  });

  // 缓存按用户隔离：同一设备换账号/退出登录后不会读到上一个人的离线数据
  const cacheKey =
    classCode && user?.sno ? `timetable:${user.sno}:${classCode}:${weekParam ?? 'cur'}` : null;
  useEffect(() => {
    if (cacheKey && weekQuery.data) {
      saveOfflineCache(cacheKey, weekQuery.data);
      caps.widgets.refreshNow();
    }
  }, [cacheKey, weekQuery.data]);
  const offlineFallback = useMemo(
    () => (cacheKey && weekQuery.isError ? loadOfflineCache<TimetableWeek>(cacheKey) : null),
    [cacheKey, weekQuery.isError],
  );
  const week = weekQuery.data ?? offlineFallback?.data;
  const usingOfflineCache = Boolean(!weekQuery.data && offlineFallback);
  const canChangeWeek = Boolean(week?.termConfigured) && baseWeek !== null;
  const shownWeekNo =
    typeof week?.week === 'number' ? week.week : weekParam !== null ? weekParam : baseWeek;
  const atFirstWeek = shownWeekNo !== null && shownWeekNo <= 1;
  const atLastWeek = shownWeekNo !== null && shownWeekNo >= 30;

  const periods = useMemo(() => week?.periods ?? [], [week]);
  const todayDate = todayQuery.data?.date ?? todayDateString();
  const periodCount = useMemo(() => gridPeriodCount(week), [week]);
  const dayBlocks = useMemo(() => (week ? buildWeekBlocks(week) : []), [week]);
  const totalBlocks = dayBlocks.reduce((sum, day) => sum + day.blocks.length, 0);

  const states = useMemo(() => {
    const map = new Map<string, string>();
    for (const course of todayQuery.data?.courses ?? []) {
      map.set(course.blockId ?? course.id, course.state);
    }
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
    <PageContainer maxWidth="wide">
      <PageHeader
        title="课表"
        description={`${currentWorkspace?.name ?? '未选择班级'}${
          week
            ? week.week !== null
              ? ` · 第 ${week.week} 周（${formatWeekRange(week.range)}）`
              : ` · 未设置学期，按本周显示（${formatWeekRange(week.range)}）`
            : ''
        }`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              leftIcon={<CalendarPlus className="size-3.5" />}
              disabled={!classCode}
              onClick={() => setIcsOpen(true)}
            >
              日历订阅
            </Button>
            {canManageTimetable ? (
            <>
              <Dropdown
                className="sm:hidden"
                align="right"
                widthClass="w-40"
                trigger={({ toggle: t }) => (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label="更多课表操作"
                    onClick={t}
                  >
                    <MoreHorizontal className="size-4" />
                    管理课表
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
                size="sm"
                variant="outline"
                leftIcon={<CalendarDays className="size-3.5" />}
                onClick={() => setTermOpen(true)}
                className="hidden sm:inline-flex"
              >
                {week?.termConfigured ? '学期设置' : '设置学期'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                leftIcon={<Clock className="size-3.5" />}
                onClick={() => setPeriodsOpen(true)}
                className="hidden sm:inline-flex"
              >
                节次时间
              </Button>
              <Button
                size="sm"
                leftIcon={<CalendarPlus className="size-3.5" />}
                onClick={() => openCreate(weekday, 1)}
                className="hidden sm:inline-flex"
              >
                加课
              </Button>
            </>
          ) : null}
          </div>
        }
      />

      <FilterBar
        actions={
          nextHint ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-[12px] font-medium text-accent">
              <Clock className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{nextHint}</span>
            </span>
          ) : null
        }
      >
        <div className="flex items-center gap-1.5">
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
        <Badge tone={weekOffset === 0 ? 'brand' : 'outline'} dot={weekOffset === 0}>
          {week ? (week.week !== null ? `第 ${week.week} 周` : '未设学期') : '第 — 周'}
        </Badge>
        {week ? <span className="text-[12px] text-fg-subtle">{formatWeekRange(week.range)}</span> : null}
        {weekOffset !== 0 ? (
          <span className="text-[12px] text-fg-subtle">（浏览其他周）</span>
        ) : null}
      </FilterBar>

      {!classCode ? (
        <Card>
          <EmptyState
            icon={<CalendarDays className="size-5" />}
            title="还没有选择班级"
            description="在右上角切换到一个班级工作区后，就能看到该班的课表了。"
          />
        </Card>
      ) : weekQuery.isError && !usingOfflineCache ? (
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
            <InlineNotice tone="info">
              这周还没有排课。点任意空白格加课，或者先在「节次时间」里配置作息时间。
            </InlineNotice>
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

          <p className="px-1 text-[11.5px] text-fg-subtle">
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

      {usingOfflineCache && offlineFallback ? (
        <InlineNotice tone="warning" title="当前处于离线只读模式">
          网络暂不可用，正在展示本地缓存的课表快照（更新于 {formatCacheAge(offlineFallback.savedAt)}）。恢复联网后点击刷新即可同步最新调课。
        </InlineNotice>
      ) : null}

      <IcsSubscribeDialog
        open={icsOpen}
        onOpenChange={setIcsOpen}
        classCode={classCode}
        className={currentWorkspace?.name}
      />

      <TermDialog
        open={termOpen}
        onOpenChange={setTermOpen}
        classCode={classCode}
        termStart={week?.termStart ?? null}
        currentWeek={week?.week ?? null}
      />
    </PageContainer>
  );
}
