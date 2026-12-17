import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CalendarPlus, MapPin } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Tabs } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { checkinApi } from './api';
import type { TimetableToday } from '@/features/timetable/types';

/**
 * 「今日课程」快速发布签到。
 *
 * 班委课前要做的事很固定：找到今天这节课 → 建一个签到 → 打开大屏。前两步本来
 * 要手填标题、时间、教学楼位置，现在直接读课表。
 *
 * 课程签到的默认策略（产品定的）：
 *   · 只开**定位**，不开二维码 —— 教室里学生本来就在，走过来点一下就行，
 *     不用再举着手机找大屏
 *   · **不开签退** —— 课堂签到只记到课，签退要开的另外手动勾
 *   · 围栏用课表里的教学楼定位；没设过就退回到「不限位置」
 */
export function TodayCoursesBar({ classCode }: { classCode: string | null }) {
  const toast = useToast();
  const navigate = useNavigate();

  /** 提前建明天的签到是常见需求，所以给今天/明天两个 tab */
  const [dayOffset, setDayOffset] = useState(0);

  const targetDate = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, [dayOffset]);

  const todayQuery = useQuery({
    queryKey: ['timetable', 'today', classCode, targetDate],
    queryFn: () =>
      api.get<TimetableToday>(
        `/timetable/today?date=${targetDate}${classCode ? `&classCode=${classCode}` : ''}`,
      ),
    enabled: Boolean(classCode),
    staleTime: 60_000,
  });

  /**
   * 活动标题统一成 `MM-DD 课程名`（如「12-07 中国近现代史纲要」）。
   *
   * 和导入的历史活动（「12-04 近代史」「12-06 周日自习 下午」）保持一致 ——
   * 列表里同一天有多个活动时，光看课程名分不清是哪天的；
   * 而且同名活动连在一起时，带日期才认得出来。
   */
  const titleOf = (date: string, name: string): string => {
    const md = date.slice(5); // '2026-12-07' → '12-07'
    return md ? `${md} ${name}` : name;
  };

  /**
   * 课表的日期/时间是**用户本地**的墙上时间，必须解析成本地时刻后再
   * `toISOString()`。直接传 `2026-12-07T08:00:00`（无时区）会让服务端按
   * 自己的时区解析；服务端跑在 UTC 时整节课会偏移 8 小时。
   */
  const localDateTimeIso = (date: string, time: string): string | null => {
    const value = new Date(`${date}T${time}:00`);
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  };

  const publish = useMutation({
    mutationFn: (vars: { title: string; startAt: string; endAt: string; fence?: { lat: number; lng: number; radius: number } | null }) =>
      checkinApi.createActivity({
        title: vars.title,
        classCode: classCode as string,
        type: 'course',
        startAt: vars.startAt,
        endAt: vars.endAt,
        checkinPolicy: {
          windowMin: 15,
          methods: ['location'],
          enforceRoster: true,
          allowCheckout: false,
          ...(vars.fence ? { fence: vars.fence } : {}),
        },
        scorePolicy: { category: 'course', eventPoints: 0 },
      }),
    onSuccess: (data: { id: string; title: string }) => {
      toast.success('签到已发布', `${data.title} · 已自动开启`);
      void navigate({ to: '/checkin/$activityId', params: { activityId: data.id } });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const courses = todayQuery.data?.courses ?? [];
  /**
   * 只列还能建签到的课：
   *   今天 → 跳过已经结束的（建了也没人签）
   *   明天 → 全部保留（state 由后端统一给 upcoming）
   */
  const usable = courses.filter(
    (c) => c.state !== 'ended' && c.state !== 'cancelled' && c.timeText,
  );

  if (!classCode || todayQuery.isLoading || usable.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <div className="min-w-0">
          <CardTitle className="text-[15px] font-semibold">今日课程</CardTitle>
          <p className="mt-1 text-[12px] text-fg-muted">
            点一下就用这节课的时间和教学楼位置发签到（默认只开定位、不开签退）
          </p>
        </div>
        <Tabs
          variant="pill"
          items={[
            { value: '0', label: '今天' },
            { value: '1', label: '明天' },
          ]}
          value={String(dayOffset)}
          onChange={(value) => setDayOffset(Number(value))}
        />
      </CardHeader>
      <div className="grid gap-2 sm:grid-cols-2">
        {usable.map((course) => {
          const [startTime, endTime] = (course.timeText ?? '').split('-');
          const date = todayQuery.data?.date ?? '';
          const running = course.state === 'ongoing';
          return (
            <div
              key={course.blockId ?? course.id}
              className="flex items-center justify-between gap-3 rounded-[10px] border border-border bg-surface-2/60 px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-fg">{course.name}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-fg-muted">
                  <span className="tabular-nums">{course.timeText}</span>
                  {course.location ? (
                    <span className="inline-flex items-center gap-0.5">
                      <MapPin className="size-3" aria-hidden />
                      {course.location}
                    </span>
                  ) : null}
                  {running ? <Badge tone="success" size="sm">进行中</Badge> : null}
                </p>
              </div>
              {/*
                课程没设定位点时**不允许**直接发签到。
                发布走的是 `methods:['location']`，没有 fence 就等于「在哪儿都能签」，
                学生躺宿舍也能签上 —— 班委不会注意这个细节，事后也查不出来。
                （手动新建活动的弹窗有这个校验，一键发布原来漏了。）
              */}
              <Button
                size="sm"
                variant={running ? 'primary' : 'outline'}
                leftIcon={<CalendarPlus className="size-3.5" />}
                loading={publish.isPending}
                disabled={!course.fence}
                title={course.fence ? undefined : '这门课还没有定位点，先到课表里设置'}
                onClick={() => {
                  const startAt = localDateTimeIso(date, startTime ?? '');
                  const endAt = localDateTimeIso(date, endTime ?? '');
                  if (!startAt || !endAt) {
                    toast.error('课程时间格式不正确，无法发布签到');
                    return;
                  }
                  publish.mutate({
                    title: titleOf(date, course.name),
                    startAt,
                    endAt,
                    fence: course.fence ?? null,
                  });
                }}
              >
                {course.fence ? '发签到' : '需先设定位'}
              </Button>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
