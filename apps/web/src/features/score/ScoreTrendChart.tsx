import { useMemo } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { TrendingUp } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDelta, type ScoreEntry, type TrendPoint, buildTrend } from './types';

/** 折线图的 tooltip：颜色全部走 token，暗色模式自动跟随 */
const TOOLTIP_STYLE = {
  background: 'var(--cp-surface)',
  border: '1px solid var(--cp-border)',
  borderRadius: 10,
  boxShadow: 'var(--cp-shadow-card)',
  fontSize: 12,
  padding: '6px 10px',
  color: 'var(--cp-fg)',
} as const;

interface ChartTooltipProps {
  active?: boolean;
  payload?: { payload?: TrendPoint }[];
}

function ChartTooltip({ active, payload }: ChartTooltipProps) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  return (
    <div style={TOOLTIP_STYLE}>
      <p className="font-medium" style={{ color: 'var(--cp-fg)' }}>
        {point.date}
      </p>
      <p style={{ color: 'var(--cp-fg-muted)' }}>
        当日 {formatDelta(point.delta)} · 累计{' '}
        <span className="font-semibold tabular-nums" style={{ color: 'var(--cp-fg)' }}>
          {point.total}
        </span>
      </p>
    </div>
  );
}

export interface ScoreTrendChartProps {
  entries: ScoreEntry[] | undefined;
  loading?: boolean;
}

/**
 * 我的积分走势：按日期累计的折线（recharts）。
 * 只统计有效分录，末点 = 当前总分；无数据时给出空态而不是空图。
 */
export function ScoreTrendChart({ entries, loading = false }: ScoreTrendChartProps) {
  const data = useMemo(() => buildTrend(entries ?? []), [entries]);

  if (!loading && data.length === 0) {
    return (
      <EmptyState
        icon={<TrendingUp className="size-5" aria-hidden />}
        title="还没有积分记录"
        description="活动结算或班长手工录分后，这里会显示按日累计的走势。"
      />
    );
  }

  if (loading) {
    return <div className="h-full min-h-[220px] animate-pulse rounded-[10px] bg-surface-2" aria-hidden />;
  }

  return (
    <div className="h-full min-h-[220px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
          <CartesianGrid stroke="var(--cp-border)" strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="date"
            tick={{ fontSize: 11, fill: 'var(--cp-fg-subtle)' }}
            tickFormatter={(value: string) => value.slice(5)}
            stroke="var(--cp-border)"
            tickLine={false}
            minTickGap={16}
          />
          <YAxis
            tick={{ fontSize: 11, fill: 'var(--cp-fg-subtle)' }}
            stroke="var(--cp-border)"
            tickLine={false}
            width={44}
            allowDecimals={false}
          />
          <Tooltip content={<ChartTooltip />} />
          <Line
            type="monotone"
            dataKey="total"
            stroke="var(--cp-brand)"
            strokeWidth={2}
            dot={{ r: 2.5, fill: 'var(--cp-brand)', strokeWidth: 0 }}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
