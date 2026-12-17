import {
  CalendarClock,
  CalendarOff,
  CircleSlash,
  DoorOpen,
  Hourglass,
  ShieldAlert,
  UserCheck,
  Users,
} from 'lucide-react';
import { StatCard } from '@/components/StatCard';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { percent } from './meta';
import type { CheckinPhase, CheckinStats } from './types';

export interface CheckinStatsRowProps {
  stats: CheckinStats | null | undefined;
  loading?: boolean;
  /**
   * 待审条数：班委视角由明细统计回填。
   * `undefined` = 用 `stats.pending`（旧后端可能没有）；`null` = 明确不显示（学生视角）。
   */
  pending?: number | null;
  /**
   * 「还没签退」的人数：**已签到但没有任何有效签退记录**，由班委视角的明细回填。
   * `undefined` / `null` = 不显示（学生视角看不到明细 / 活动没开签退）。
   *
   * 注意这**不是**后端 `checkoutMissing`（那个语义是「签退窗口已过仍未退」，给结算用）。
   * 详见 `AttendancePanel` 里 `awaitingCheckoutCount` 的注释。
   */
  checkoutMissing?: number | null;
  /**
   * 当前相位，只用来决定「未签退」卡片的 hint 文案：
   * 窗口还没开 / 还能补 / 已经补不了了，三种情况对用户的意义完全不同。
   * 不传则退回中性文案。
   */
  phase?: CheckinPhase;
  /**
   * 风险条数：`GET /activities/:id/risks` 的 `items.length`。
   * `undefined` / `null` = 不显示或不适用。
   */
  risks?: number | null;
}

/**
 * 「未签退 / 待签退」卡片的 hint 文案。
 *
 * 为什么要按相位分开说：同一个数字（还没签退的人数）在不同时刻含义完全不同 ——
 *   · 活动还没结束 → 人家还没到该签退的时候，说「未签退」等于冤枉人
 *   · 签退窗口开着 → 还能自己补，不慌
 *   · 窗口已过     → 只能找班委，要明确指路
 * 原来只有一句「早退只标记不改状态」，三种情况通用，等于什么都没说。
 */
function checkoutMissingHint(
  count: number,
  outCount: number | null,
  phase: CheckinPhase | undefined,
): string {
  if (count <= 0) return '该走的都签退了';
  const done = outCount !== null ? `已签退 ${outCount} 人` : '';
  switch (phase) {
    case 'before':
    case 'checkin':
    case 'late':
      return '还没到签退时间，活动结束后可签退';
    case 'checkout':
      return done ? `${done}，窗口开着还能补` : '签退窗口开着，还能补';
    case 'ended':
      return done ? `${done}，已过窗口需班委补录` : '已过签退窗口，需班委补录';
    default:
      return done ? `${done}，早退只标记不改状态` : '早退只标记不改状态';
  }
}

/**
 * 签到统计 + 到场率。
 * 口径与后端 `ActivityRosterService.stats` 一致：early 计入 present，absent 用减法得出。
 * 班委视角额外三张卡：
 *  - 「待审」：`stats.pending` / 明细回填（契约 §3：pending 单独计数，不计入已到/缺勤）；
 *  - 「未签退」：明细 `checkoutMissing` 计数（早退只标记不改状态）；
 *  - 「风险」：`GET /risks` 条数（手机共用 / 围栏外 / 位移异常 / 定位精度低）。
 */
export function CheckinStatsRow({
  stats,
  loading = false,
  pending,
  checkoutMissing,
  phase,
  risks,
}: CheckinStatsRowProps) {
  const present = stats?.present ?? 0;
  const late = stats?.late ?? 0;
  const absent = stats?.absent ?? 0;
  const leave = stats?.leave ?? 0;
  const total = stats?.total ?? 0;
  const arrived = present + late;
  /*
    到场率的分母要扣掉请假。

    31 人里 9 人请假、17 人到场 —— 按 31 算是 58%（看起来大面积旷课），
    按 22（应到 − 请假）算是 77%。请假是批过的，不该拉低到场率。
    分母扣空了就退回总数，避免除零。
  */
  const attending = Math.max(0, total - leave);
  const rate = percent(arrived, attending > 0 ? attending : total);
  const pendingCount = pending === undefined ? (stats?.pending ?? null) : pending;
  const showPending = typeof pendingCount === 'number';
  const showMissing = typeof checkoutMissing === 'number';
  const showRisks = typeof risks === 'number';
  const outCount = typeof stats?.out === 'number' ? stats.out : null;

  const cardCount =
    5 + (showPending ? 1 : 0) + (showMissing ? 1 : 0) + (showRisks ? 1 : 0);
  // 不硬挤：2 列（手机）起，宽屏按卡片数铺满一行／两行，绝不留半行空位
  const GRID: Record<number, string> = {
    5: 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5',
    6: 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6',
    7: 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4',
    8: 'grid-cols-2 sm:grid-cols-4',
  };

  return (
    <div className="space-y-3">
      <div className={`grid gap-2 sm:gap-3 ${GRID[cardCount] ?? 'grid-cols-2 sm:grid-cols-4'}`}>
        <StatCard
          label="应到"
          value={total}
          unit="人"
          icon={<Users className="size-4" />}
          tone="brand"
          loading={loading}
        />
        <StatCard
          label="已到"
          value={present}
          unit="人"
          hint={late > 0 ? `含迟到 ${late} 人` : undefined}
          icon={<UserCheck className="size-4" />}
          tone="success"
          loading={loading}
        />
        <StatCard
          label="迟到"
          value={late}
          unit="人"
          icon={<CalendarClock className="size-4" />}
          tone="warning"
          loading={loading}
        />
        <StatCard
          label="缺勤"
          value={absent}
          unit="人"
          icon={<CircleSlash className="size-4" />}
          tone="danger"
          loading={loading}
        />
        <StatCard
          label="请假"
          value={leave}
          unit="人"
          hint={leave > 0 ? '已批准，不计入缺勤' : '没有请假记录'}
          icon={<CalendarOff className="size-4" />}
          tone="accent"
          loading={loading}
        />
        {showMissing ? (
          <StatCard
            // 活动还没结束就叫「待签退」—— 那时候人家本来就不用签退，
            // 写「未签退」看起来像在指责同学旷签退。
            label={phase === 'ended' ? '未签退' : '待签退'}
            value={checkoutMissing}
            unit="人"
            hint={checkoutMissingHint(checkoutMissing, outCount, phase)}
            icon={<DoorOpen className="size-4" />}
            tone="warning"
            loading={loading}
          />
        ) : null}
        {showPending ? (
          <StatCard
            label="待审"
            value={pendingCount}
            unit="条"
            hint={pendingCount > 0 ? '高风险记录需班委裁定' : '没有待审记录'}
            icon={<Hourglass className="size-4" />}
            tone="warning"
            loading={loading}
          />
        ) : null}
        {showRisks ? (
          <StatCard
            label="风险"
            value={risks}
            unit="条"
            hint={risks > 0 ? '手机共用 / 围栏外等线索' : '没有风险线索'}
            icon={<ShieldAlert className="size-4" />}
            tone={risks > 0 ? 'danger' : 'success'}
            loading={loading}
          />
        ) : null}
      </div>

      <Card padding="sm">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[12px] text-fg-muted">到场率</p>
          <p className="text-[12px] tabular-nums text-fg-muted">
            {arrived} / {attending > 0 ? attending : total} 人 · {rate}%
          </p>
        </div>
        <Progress
          className="mt-2"
          value={arrived}
          max={(attending > 0 ? attending : total) || 1}
          tone={rate >= 90 ? 'success' : rate >= 60 ? 'warning' : 'danger'}
        />
      </Card>
    </div>
  );
}
