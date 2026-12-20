import { useQuery } from '@tanstack/react-query';
import { Bluetooth, MapPin, Radio, RefreshCw, Wifi } from 'lucide-react';
import { useState } from 'react';
import { DataTable, type Column } from '@/components/DataTable';
import { Badge, Button, Progress, QuickPills, SectionBlock } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatTimeOfDay } from '@/lib/datetime';

export interface PresenceStatus {
  activityId: string;
  windowKind: 'in' | 'out';
  confidence: number;
  suggestCheckin: boolean;
  hint: string;
  lastSeenAt: string | null;
  sampleCount: number;
}

export interface PresenceRosterItem {
  personSno: string;
  windowKind: 'in' | 'out';
  confidence: number;
  wifiHits: number;
  bleHits: number;
  bestDistM: number | null;
  firstSeenAt: string;
  lastSeenAt: string;
  signalHint: string;
}

/**
 * 学生视角：单活动无感在场置信度徽章（对接 `GET /checkin/presence/status`）。
 */
export function PresenceStatusBadge({
  activityId,
  windowKind = 'in',
  enabled = true,
}: {
  activityId: string;
  windowKind?: 'in' | 'out';
  enabled?: boolean;
}) {
  const q = useQuery({
    queryKey: ['checkin', 'presence', 'status', activityId, windowKind],
    queryFn: () =>
      api.get<PresenceStatus>(
        `/checkin/presence/status?activityId=${encodeURIComponent(activityId)}&windowKind=${windowKind}`,
      ),
    enabled,
    staleTime: 20_000,
    retry: false,
  });

  if (!q.data || q.data.sampleCount === 0) return null;

  const pct = Math.round(q.data.confidence * 100);
  return (
    <span
      title={q.data.hint}
      className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[11px] text-fg-muted"
    >
      <Radio
        className={`size-3 ${q.data.suggestCheckin ? 'text-success' : 'text-fg-subtle'}`}
        aria-hidden
      />
      <span>在场度 {pct}%</span>
      {q.data.suggestCheckin ? <span className="font-medium text-success">· 建议签到</span> : null}
    </span>
  );
}

/**
 * 班委视角：活动无感在场证据花名册（对接 `GET /checkin/presence/roster?activityId=`）。
 */
export function PresenceRosterCard({ activityId }: { activityId: string }) {
  const [kindFilter, setKindFilter] = useState<'all' | 'in' | 'out'>('all');

  const rosterQ = useQuery({
    queryKey: ['checkin', 'presence', 'roster', activityId],
    queryFn: () =>
      api.get<{ items: PresenceRosterItem[] }>(
        `/checkin/presence/roster?activityId=${encodeURIComponent(activityId)}`,
      ),
  });

  const allItems = rosterQ.data?.items ?? [];
  const filtered =
    kindFilter === 'all' ? allItems : allItems.filter((r) => r.windowKind === kindFilter);

  const columns: Column<PresenceRosterItem>[] = [
    {
      key: 'sno',
      header: '学号',
      cell: (r) => (
        <div className="flex items-center gap-2">
          <span className="font-mono text-[13px] font-medium text-fg">{r.personSno}</span>
          <Badge tone={r.windowKind === 'in' ? 'brand' : 'neutral'}>
            {r.windowKind === 'in' ? '签到窗' : '签退窗'}
          </Badge>
        </div>
      ),
    },
    {
      key: 'confidence',
      header: '在场置信度',
      width: '170px',
      cell: (r) => {
        const pct = Math.round(r.confidence * 100);
        return (
          <div className="flex items-center gap-2">
            <Progress value={pct} className="h-1.5 w-20" />
            <span className="text-[12.5px] font-medium tabular-nums text-fg">{pct}%</span>
          </div>
        );
      },
    },
    {
      key: 'signals',
      header: '采集信号',
      cell: (r) => (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-fg-muted">
          <span className="inline-flex items-center gap-1">
            <Wifi className="size-3 text-brand" aria-hidden />
            {r.wifiHits}
          </span>
          <span className="inline-flex items-center gap-1">
            <Bluetooth className="size-3 text-accent" aria-hidden />
            {r.bleHits}
          </span>
          {r.bestDistM !== null ? (
            <span className="inline-flex items-center gap-1">
              <MapPin className="size-3 text-success" aria-hidden />
              {Math.round(r.bestDistM)}m
            </span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'hint',
      header: '判定说明',
      hideBelow: 'md',
      cell: (r) => <span className="text-[12px] text-fg-muted">{r.signalHint}</span>,
    },
    {
      key: 'seen',
      header: '在场时段',
      align: 'right',
      cell: (r) => (
        <span className="text-[12px] tabular-nums text-fg-subtle">
          {formatTimeOfDay(r.firstSeenAt)} – {formatTimeOfDay(r.lastSeenAt)}
        </span>
      ),
    },
  ];

  return (
    <SectionBlock
      title="无感在场证据"
      description="Android 客户端在签到窗口内采集的 Wi-Fi / 蓝牙 / 地理围栏在场复核数据"
      badge={<Badge tone="neutral">{allItems.length} 条记录</Badge>}
      actions={
        <Button
          size="sm"
          variant="ghost"
          loading={rosterQ.isFetching}
          onClick={() => void rosterQ.refetch()}
        >
          <RefreshCw className="size-3.5" aria-hidden />
          刷新
        </Button>
      }
      padded={false}
    >
      <div className="border-b border-border/70 px-4 py-2.5">
        <QuickPills
          aria-label="窗口类型筛选"
          value={kindFilter}
          onChange={setKindFilter}
          options={[
            { value: 'all', label: '全部窗口', count: allItems.length },
            {
              value: 'in',
              label: '签到窗口',
              count: allItems.filter((x) => x.windowKind === 'in').length,
            },
            {
              value: 'out',
              label: '签退窗口',
              count: allItems.filter((x) => x.windowKind === 'out').length,
            },
          ]}
        />
      </div>
      <DataTable
        columns={columns}
        rows={filtered}
        rowKey={(r) => `${r.personSno}-${r.windowKind}`}
        loading={rosterQ.isLoading}
        error={rosterQ.isError ? errorMessage(rosterQ.error) : null}
        onRetry={() => void rosterQ.refetch()}
        emptyTitle="暂无无感在场记录"
        emptyDescription="当同学使用 Android 客户端进入教室围栏或连上教室 Wi-Fi 后，在场证据会自动汇总到这里。"
        className="rounded-none border-0 shadow-none"
      />
    </SectionBlock>
  );
}
