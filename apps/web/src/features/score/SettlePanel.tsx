import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, CircleCheck, CircleDashed, TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import type { SettleOverviewItem, SettleOverviewResponse, SettlePreviewResponse, SettleResultResponse } from './types';

/**
 * 结算中心。
 *
 * 旧版是「下拉选一个活动 → 预览 → 确认」：20 多个活动挤在一个 select 里，
 * 分不清哪个结算过，结果线上 12 个已结束活动一个都没结算、积分一条没进账。
 *
 * 现在改成列表：已结束的活动全部列出来，按「待结算 / 已结算」分组，
 * 每行直接显示到场分布和预计分录数，一键结算，也支持批量。
 */

const CATEGORY_LABEL: Record<string, string> = {
  course: '课程',
  selfstudy: '自习',
  event: '活动',
  other: '其他',
};

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function SettlePanel({
  classCode,
  onSettled,
}: {
  classCode: string | null;
  onSettled: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [confirmTarget, setConfirmTarget] = useState<SettleOverviewItem | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [showSettled, setShowSettled] = useState(false);

  const overview = useQuery({
    queryKey: ['score', 'settle-overview', classCode],
    queryFn: () =>
      api.get<SettleOverviewResponse>(`/score/settle-overview${classCode ? `?classCode=${classCode}` : ''}`),
    enabled: Boolean(classCode),
    staleTime: 30_000,
  });

  /** `?? []` 每次渲染都会造新数组；包一层 useMemo，下游 useMemo 才会真正生效 */
  const items = useMemo(() => overview.data?.items ?? [], [overview.data]);
  const pending = useMemo(
    () => items.filter((i) => !i.settled && i.hasRecords),
    [items],
  );
  const settled = useMemo(() => items.filter((i) => i.settled), [items]);
  /** 已结束但一条签到记录都没有：结算也产生不了分录，单独提示，不混进待办 */
  const empty = useMemo(() => items.filter((i) => !i.settled && !i.hasRecords), [items]);

  const settleOne = useMutation({
    mutationFn: (activityId: string) =>
      api.post<SettleResultResponse>(`/activities/${activityId}/settle`),
    onSuccess: (data) => {
      if (data.skipped) {
        toast.info('本次结算已跳过', data.reason ?? '活动配置与签到结果未变化');
      } else {
        toast.success(`结算完成`, `新增 ${data.created} 条分录`);
      }
      setConfirmTarget(null);
      onSettled();
    },
    onError: (err) => toast.error(errorMessage(err, '结算失败')),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['score'] });
      void overview.refetch();
    },
  });

  const settleBatch = useMutation({
    mutationFn: async (ids: string[]) => {
      const results: SettleResultResponse[] = [];
      for (const id of ids) {
        results.push(await api.post<SettleResultResponse>(`/activities/${id}/settle`));
      }
      return results;
    },
    onSuccess: (results) => {
      const created = results.reduce((n, r) => n + (r.created ?? 0), 0);
      const skipped = results.filter((r) => r.skipped).length;
      toast.success(
        `批量结算完成`,
        `新增 ${created} 条分录${skipped > 0 ? `，跳过 ${skipped} 个（无变化）` : ''}`,
      );
      setBatchOpen(false);
      onSettled();
    },
    onError: (err) =>
      toast.error(
        errorMessage(err, '批量结算失败'),
        '已结算成功的活动不会回滚；列表已按服务端结果刷新',
      ),
    // 批量是逐个请求：中途失败时前面的活动已经写入分录，失败分支也必须刷新，
    // 否则页面仍把它们列为「待结算」，用户重复点击会反复请求。
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['score'] });
      void overview.refetch();
    },
  });

  if (overview.isLoading) {
    return <p className="py-8 text-center text-[13px] text-fg-muted">正在读取结算状态…</p>;
  }
  if (overview.isError) {
    return <p className="py-8 text-center text-[13px] text-danger">{errorMessage(overview.error)}</p>;
  }

  return (
    <div className="space-y-4">
      {/* 顶部：一眼看清有多少待结算 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <span className="text-[13px] text-fg">
            <span className="font-semibold tabular-nums text-fg">{pending.length}</span>
            <span className="text-fg-muted"> 个活动待结算</span>
          </span>
          {settled.length > 0 ? (
            <span className="text-[12px] text-fg-subtle">已结算 {settled.length} 个</span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {settled.length > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => setShowSettled((v) => !v)}>
              {showSettled ? '隐藏已结算' : '查看已结算'}
            </Button>
          ) : null}
          {pending.length > 0 ? (
            <Button
              size="sm"
              leftIcon={<Calculator className="size-3.5" />}
              onClick={() => setBatchOpen(true)}
            >
              全部结算（{pending.length}）
            </Button>
          ) : null}
        </div>
      </div>

      {/* 待结算列表 */}
      {pending.length === 0 ? (
        <div className="rounded-[10px] border border-dashed border-border py-10 text-center">
          <CircleCheck className="mx-auto size-6 text-success" aria-hidden />
          <p className="mt-2 text-[13px] text-fg">所有已结束的活动都结算完了</p>
          {empty.length > 0 ? (
            <p className="mt-1 text-[11px] text-fg-subtle">
              另有 {empty.length} 个活动没有任何签到记录，结算也产生不了分录
            </p>
          ) : null}
        </div>
      ) : (
        <div className="space-y-1.5">
          {pending.map((item) => (
            <SettleRow key={item.activityId} item={item} onSettle={() => setConfirmTarget(item)} />
          ))}
        </div>
      )}

      {/* 已结算（折叠） */}
      {showSettled && settled.length > 0 ? (
        <div className="space-y-1.5">
          <p className="pt-2 text-[12px] font-medium text-fg-subtle">已结算</p>
          {settled.map((item) => (
            <SettleRow key={item.activityId} item={item} onSettle={() => setConfirmTarget(item)} />
          ))}
        </div>
      ) : null}

      {/* 单个结算确认 */}
      <Dialog
        open={Boolean(confirmTarget)}
        onOpenChange={(open) => { if (!open) setConfirmTarget(null); }}
        title={confirmTarget?.settled ? '重新结算' : '确认结算'}
        description={confirmTarget?.title}
        dismissible={!settleOne.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmTarget(null)} disabled={settleOne.isPending}>
              取消
            </Button>
            <Button
              loading={settleOne.isPending}
              onClick={() => confirmTarget && settleOne.mutate(confirmTarget.activityId)}
            >
              {confirmTarget?.settled ? '重新结算' : '确认结算'}
            </Button>
          </>
        }
      >
        {confirmTarget ? <SettleConfirmBody item={confirmTarget} /> : null}
      </Dialog>

      {/* 批量确认 */}
      <Dialog
        open={batchOpen}
        onOpenChange={setBatchOpen}
        title={`批量结算 ${pending.length} 个活动`}
        description="逐个结算，无变化的活动会自动跳过"
        dismissible={!settleBatch.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setBatchOpen(false)} disabled={settleBatch.isPending}>
              取消
            </Button>
            <Button
              loading={settleBatch.isPending}
              onClick={() => settleBatch.mutate(pending.map((i) => i.activityId))}
            >
              全部结算
            </Button>
          </>
        }
      >
        <div className="max-h-64 space-y-1 overflow-y-auto">
          {pending.map((item) => (
            <div key={item.activityId} className="flex items-center justify-between gap-2 rounded-[8px] bg-surface-2/60 px-2.5 py-1.5 text-[12px]">
              <span className="min-w-0 truncate text-fg">{item.title}</span>
              <span className="shrink-0 tabular-nums text-fg-subtle">{fmtDate(item.endAt)}</span>
            </div>
          ))}
        </div>
      </Dialog>
    </div>
  );
}

/** 一行活动 */
function SettleRow({ item, onSettle }: { item: SettleOverviewItem; onSettle: () => void }) {
  const c = item.counts;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[10px] border border-border bg-surface-2/40 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-medium text-fg">{item.title}</span>
          <Badge tone="neutral" size="sm">{CATEGORY_LABEL[item.category] ?? item.category}</Badge>
          {item.settled ? <Badge tone="success" size="sm">已结算</Badge> : null}
        </div>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-fg-muted">
          <span className="tabular-nums">{fmtDate(item.endAt)}</span>
          <span>到 {c.present}</span>
          {c.late > 0 ? <span className="text-warning">迟 {c.late}</span> : null}
          {c.early > 0 ? <span className="text-warning">早退 {c.early}</span> : null}
          {c.leave > 0 ? <span>假 {c.leave}</span> : null}
          {c.absent > 0 ? <span className="text-danger">缺 {c.absent}</span> : null}
          {c.out > 0 ? <span>签退 {c.out}</span> : null}
        </p>
      </div>
      <Button
        variant={item.settled ? 'ghost' : 'outline'}
        size="sm"
        onClick={onSettle}
        leftIcon={item.settled ? undefined : <Calculator className="size-3.5" />}
      >
        {item.settled ? '重新结算' : '结算'}
      </Button>
    </div>
  );
}

/** 确认弹窗里的明细：拿 preview 的实时数据 */
function SettleConfirmBody({ item }: { item: SettleOverviewItem }) {
  const preview = useQuery({
    queryKey: ['score', 'settle-preview', item.activityId],
    queryFn: () => api.get<SettlePreviewResponse>(`/activities/${item.activityId}/settle-preview`),
    retry: 0,
    staleTime: 0,
  });

  if (preview.isLoading) {
    return <p className="py-4 text-center text-[12px] text-fg-muted">正在计算…</p>;
  }
  if (preview.isError) {
    return <p className="py-4 text-center text-[12px] text-danger">{errorMessage(preview.error)}</p>;
  }
  const d = preview.data;
  if (!d) return null;

  return (
    <div className="space-y-3">
      {d.skipped ? (
        <div className="flex items-start gap-2 rounded-[8px] border border-warning/30 bg-warning/10 px-2.5 py-2 text-[12px] text-fg">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
          <span>活动配置与签到结果都没变化，结算会被跳过，不会重复计分。</span>
        </div>
      ) : null}
      <div className="grid grid-cols-3 gap-1.5 text-center">
        {[
          { k: 'present', label: '到场', v: d.summary.present, tone: 'text-success' },
          { k: 'late', label: '迟到', v: d.summary.late, tone: 'text-warning' },
          { k: 'early', label: '早退', v: d.summary.early, tone: 'text-warning' },
          { k: 'absent', label: '缺席', v: d.summary.absent, tone: 'text-danger' },
          { k: 'leave', label: '请假', v: d.summary.leave, tone: 'text-fg-muted' },
          { k: 'planned', label: '将写分录', v: d.planned, tone: 'text-fg' },
        ].map((x) => (
          <div key={x.k} className="rounded-[8px] bg-surface-2 px-1 py-1.5">
            <p className="text-[10px] text-fg-subtle">{x.label}</p>
            <p className={cn('text-[15px] font-semibold tabular-nums', x.tone)}>{x.v}</p>
          </div>
        ))}
      </div>
      {d.settledAt ? (
        <p className="flex items-center gap-1.5 text-[11px] text-fg-subtle">
          <CircleDashed className="size-3" aria-hidden />
          上次结算：{new Date(d.settledAt).toLocaleString('zh-CN')}（第 {d.settleVersion} 版）
        </p>
      ) : null}
    </div>
  );
}
