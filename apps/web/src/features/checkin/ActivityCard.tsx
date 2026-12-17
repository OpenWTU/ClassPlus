import { Link } from '@tanstack/react-router';
import { Clock, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/cn';
import { ACTIVITY_STATUS_META, ACTIVITY_TYPE_META, formatRange, percent } from './meta';
import type { ActivityRow } from './types';

export interface ActivityCardProps {
  activity: ActivityRow;
  /**
   * 「已签到 N / M」进度条。
   * 班委看它有意义（全班出勤），学生看它只是噪音 —— 所以学生折叠区传 `false`。
   */
  showProgress?: boolean;
  /** 学生视角更轻：不渲染状态/类型徽章 */
  showBadges?: boolean;
}

/** 活动卡（列表页网格与「其它活动」折叠区共用） */
export function ActivityCard({ activity, showProgress = true, showBadges = true }: ActivityCardProps) {
  const statusMeta = ACTIVITY_STATUS_META[activity.status] ?? {
    label: activity.status,
    tone: 'neutral' as const,
  };
  const typeMeta = ACTIVITY_TYPE_META[activity.type] ?? {
    label: activity.type,
    tone: 'neutral' as const,
  };
  const rate = percent(activity.checkinCount, activity.totalMembers);

  return (
    <Link
      to="/checkin/$activityId"
      params={{ activityId: activity.id }}
      className="block rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/45 focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
    >
      <Card interactive className="h-full space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate text-[15px] font-semibold text-fg">{activity.title}</h3>
            <p className="mt-1 flex items-center gap-1 text-[12px] text-fg-muted">
              <Clock className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{formatRange(activity.startAt, activity.endAt)}</span>
            </p>
          </div>
          {showBadges ? (
            <div className="flex shrink-0 flex-col items-end gap-1">
              <Badge tone={statusMeta.tone} dot>
                {statusMeta.label}
              </Badge>
              <Badge tone={typeMeta.tone}>{typeMeta.label}</Badge>
            </div>
          ) : null}
        </div>

        {showProgress ? (
          <div>
            <div className="mb-1 flex items-center justify-between text-[12px]">
              <span className="flex items-center gap-1 text-fg-muted">
                <Users className="size-3.5" aria-hidden />
                已签到
              </span>
              <span className="flex items-center gap-1.5">
                {/*
                  请假人数必须露出来。原来只有「已签到 17 / 31」，
                  班里 9 人请假时班委看到的是「14 人没来」——
                  这是最容易被误读成"大面积旷课"的一处展示。
                */}
                {(activity.leaveCount ?? 0) > 0 ? (
                  <span className="text-fg-subtle">请假 {activity.leaveCount}</span>
                ) : null}
                <span className={cn('tabular-nums', rate >= 90 ? 'text-success' : 'text-fg-muted')}>
                  {activity.checkinCount} / {activity.totalMembers}
                </span>
              </span>
            </div>
            <Progress
              value={activity.checkinCount}
              max={activity.totalMembers > 0 ? activity.totalMembers : 1}
              size="sm"
              tone={rate >= 90 ? 'success' : rate >= 60 ? 'brand' : 'warning'}
            />
          </div>
        ) : null}
      </Card>
    </Link>
  );
}
