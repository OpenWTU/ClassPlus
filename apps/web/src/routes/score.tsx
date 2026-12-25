import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Calculator, PenLine, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import {
  Badge,
  Button,
  Dialog,
  InlineNotice,
  MetricStrip,
  PageContainer,
  QuickPills,
  SectionBlock,
  useToast,
} from '@/components/ui';
import { ClassRanking, type RankRow } from '@/features/score/ClassRanking';
import { ManualEntryDialog, type PersonOption } from '@/features/score/ManualEntryDialog';
import { ScoreLedgerTable } from '@/features/score/ScoreLedgerTable';
import { ScoreTrendChart } from '@/features/score/ScoreTrendChart';
import { SettlePanel } from '@/features/score/SettlePanel';
import {
  formatInt,
  type ScoreEntry,
  type ScoreLedgerResponse,
  type ScoreMeResponse,
} from '@/features/score/types';
import { api, errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { queryKeys } from '@/lib/query';

const ROLE_RANK: Record<string, number> = {
  guest: 0,
  student: 1,
  class_officer: 2,
  class_admin: 3,
  cross_class_admin: 4,
  platform_admin: 5,
  super_admin: 6,
};

const LEDGER_PAGE_SIZE = 10;

interface PersonsResponse {
  items: PersonOption[];
  total: number;
}

interface RankingItem {
  rank: number;
  sno: string;
  name: string;
  total: number;
  isMe: boolean;
}

interface RankingResponse {
  classCode: string;
  items: RankingItem[];
  myRank: number | null;
  myTotal: number;
  total: number;
  truncated: boolean;
}

async function fetchRanking(classCode: string): Promise<RankingResponse> {
  return api.get<RankingResponse>('/score/ranking', { query: { classCode } });
}

/** 受保护路由：积分 `/score`（全端响应式重构版） */
export function ScorePage() {
  const { user, currentWorkspace, platform } = useAuth();
  const classCode = useClassCode();
  const toast = useToast();
  const queryClient = useQueryClient();

  const rank = platform ? 5 : ROLE_RANK[currentWorkspace?.role ?? 'guest'] ?? 1;
  const canOfficer = rank >= 2;

  const [page, setPage] = useState(1);
  const [manualOpen, setManualOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<ScoreEntry | null>(null);
  const [tab, setTab] = useState<'manual' | 'settle'>('manual');

  useEffect(() => {
    setPage(1);
  }, [classCode]);

  const me = useQuery({
    queryKey: queryKeys.scoreMe(classCode),
    queryFn: () =>
      api.get<ScoreMeResponse>('/score/me', {
        query: { classCode: classCode ?? undefined, limit: 500 },
      }),
    enabled: Boolean(classCode),
  });

  const ledger = useQuery({
    queryKey: queryKeys.scoreLedger(classCode, page),
    queryFn: () =>
      api.get<ScoreLedgerResponse>('/score/ledger', {
        query: {
          classCode: classCode ?? undefined,
          page,
          size: LEDGER_PAGE_SIZE,
          // 班委可查看全班流水（并在这里作废错录）；学生只允许看自己
          sno: canOfficer ? undefined : (user?.sno ?? undefined),
        },
      }),
    enabled: Boolean(classCode && user?.sno),
  });

  const needsFullTrend = (me.data?.entries.length ?? 0) >= 500;
  const trendEntries = useQuery({
    queryKey: [...queryKeys.score(classCode), 'trend-entries', user?.sno ?? null],
    queryFn: async () => {
      const size = 200;
      const all: ScoreEntry[] = [];
      const seen = new Set<string>();
      let trendPage = 1;
      for (;;) {
        const res = await api.get<ScoreLedgerResponse>('/score/ledger', {
          query: {
            classCode: classCode ?? undefined,
            sno: user?.sno,
            page: trendPage,
            size,
          },
        });
        const before = all.length;
        for (const item of res.items) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          all.push(item);
        }
        if (res.items.length === 0 || all.length >= res.total) break;
        if (all.length === before) break;
        trendPage += 1;
      }
      return all;
    },
    enabled: Boolean(classCode && user?.sno && needsFullTrend),
  });

  const ranking = useQuery({
    queryKey: queryKeys.scoreRanking(classCode),
    queryFn: () => fetchRanking(classCode as string),
    enabled: Boolean(classCode),
  });

  const persons = useQuery({
    queryKey: ['identity', classCode, 'picker'],
    queryFn: async () => {
      const items: PersonOption[] = [];
      const seen = new Set<string>();
      let personsPage = 1;
      let total = 0;
      for (;;) {
        const res = await api.get<PersonsResponse>('/identity/persons', {
          query: { classCode: classCode ?? undefined, page: personsPage, size: 200 },
        });
        const batch = res.items ?? [];
        const before = items.length;
        for (const item of batch) {
          if (seen.has(item.sno)) continue;
          seen.add(item.sno);
          items.push(item);
        }
        total = typeof res.total === 'number' ? res.total : items.length;
        if (batch.length === 0 || items.length >= total) break;
        if (items.length === before) break;
        personsPage += 1;
      }
      return { items, total };
    },
    enabled: Boolean(classCode) && canOfficer,
  });

  const rankingRows = useMemo<RankRow[]>(() => {
    const items = ranking.data?.items;
    if (!items) return [];
    return items.map((it) => ({
      rank: it.rank,
      sno: it.sno,
      name: it.name,
      total: it.total,
      isMe: it.isMe,
    }));
  }, [ranking.data]);

  const personNames = useMemo(
    () => new Map((persons.data?.items ?? []).map((p) => [p.sno, p.name])),
    [persons.data],
  );

  const refreshScores = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.score(classCode) });
  }, [queryClient, classCode]);

  const voidEntry = useMutation({
    mutationFn: (entry: ScoreEntry) => api.post(`/score/entries/${entry.id}/void`),
    onSuccess: () => {
      toast.success('分录已作废', '原始记录保留，不再计入总分');
      setVoidTarget(null);
      refreshScores();
    },
    onError: (err) => {
      toast.error(errorMessage(err, '作废失败'));
      setVoidTarget(null);
    },
  });

  const entries = needsFullTrend ? trendEntries.data ?? me.data?.entries : me.data?.entries;
  const trendBusy = needsFullTrend && (trendEntries.isLoading || trendEntries.isFetching);

  return (
    <PageContainer>
      <PageHeader
        title="积分"
        description={
          currentWorkspace
            ? `${currentWorkspace.name} · ${
                canOfficer ? '班委可手工录分、作废与活动结算' : '查看个人积分走势与班级排名'
              }`
            : '还没有绑定班级工作区'
        }
        actions={
          canOfficer ? (
            <Button
              size="sm"
              onClick={() => {
                setTab('manual');
                setManualOpen(true);
              }}
              leftIcon={<PenLine className="size-3.5" />}
            >
              手工录分
            </Button>
          ) : undefined
        }
      />

      <MetricStrip
        columns={3}
        items={[
          {
            key: 'total',
            label: '我的当前积分',
            value: me.isLoading ? '…' : `${formatInt(me.data?.total ?? 0)} 分`,
            tone: 'brand',
            hint: '仅计未作废分录',
          },
          {
            key: 'rank',
            label: '班级排名',
            value: me.data?.rank ? `第 ${me.data.rank} 名` : '—',
            tone: 'success',
            hint: me.data?.ranked ? `共 ${me.data.ranked} 人参评` : '暂无排名',
          },
          {
            key: 'entries',
            label: canOfficer ? '全班积分明细条数' : '积分明细条数',
            value: ledger.data?.total ?? me.data?.entries.length ?? 0,
            hint: canOfficer ? '全班流水，支持单条作废' : '个人历史分录',
          },
        ]}
      />

      {me.error ? (
        <InlineNotice tone="danger">{errorMessage(me.error, '积分加载失败')}</InlineNotice>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] [&>*]:min-w-0">
        <SectionBlock
          title="积分走势"
          description="按日期累计变化（不含作废分录）"
          badge={me.data ? <Badge tone="brand">{formatInt(me.data.total)} 分</Badge> : undefined}
        >
          {needsFullTrend && !trendBusy && trendEntries.isError ? (
            <InlineNotice tone="danger" className="mb-3">
              {errorMessage(trendEntries.error, '完整走势加载失败')}
              {trendEntries.data ? '，当前显示上次结果。' : '，当前仅显示最近 500 条分录。'}
            </InlineNotice>
          ) : null}
          <div className="flex min-h-[220px] flex-col">
            <ScoreTrendChart entries={entries} loading={me.isLoading || trendBusy} />
          </div>
        </SectionBlock>

        <ClassRanking
          rows={rankingRows}
          loading={ranking.isLoading}
          error={ranking.error ? errorMessage(ranking.error, '排行榜加载失败') : null}
          onRetry={() => void ranking.refetch()}
          mySno={user?.sno ?? null}
          truncated={Boolean(ranking.data?.truncated)}
          myRank={ranking.data?.myRank ?? me.data?.rank ?? null}
          ranked={ranking.data?.total ?? me.data?.ranked}
        />
      </div>

      <SectionBlock
        title="积分明细"
        description={
          canOfficer
            ? '班委可查看全班流水，支持单条作废；作废记录保留并置灰'
            : '作废记录保留并置灰；学生仅查看个人明细'
        }
        actions={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => refreshScores()}
            loading={ledger.isFetching || me.isFetching || ranking.isFetching}
          >
            <RefreshCw className="size-3.5" aria-hidden />
            刷新
          </Button>
        }
        padded={false}
      >
        <ScoreLedgerTable
          data={ledger.data}
          loading={ledger.isLoading}
          error={ledger.error ? errorMessage(ledger.error, '明细加载失败') : null}
          onRetry={() => refreshScores()}
          page={page}
          size={LEDGER_PAGE_SIZE}
          onPageChange={setPage}
          canVoid={canOfficer}
          onVoid={setVoidTarget}
          voidingId={voidEntry.isPending ? (voidTarget?.id ?? null) : null}
          personNames={personNames}
        />
      </SectionBlock>

      {canOfficer ? (
        <SectionBlock
          title={
            <span className="inline-flex items-center gap-1.5">
              <Calculator className="size-4 text-brand" aria-hidden />
              班委积分操作
            </span>
          }
          description="录分与结算立即写入分录；活动结算支持幂等重跑，不会重复计分"
          badge={<Badge tone="brand">班委权限</Badge>}
          actions={
            <QuickPills
              aria-label="班委积分操作切换"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'manual', label: '手工录分' },
                { value: 'settle', label: '活动结算' },
              ]}
            />
          }
        >
          {tab === 'manual' ? (
            <div className="space-y-3">
              <p className="text-[13px] leading-relaxed text-fg-muted">
                给指定同学写入一条独立分录（可正可负）：选人 → 填分值 → 写事由。录错可在上方明细中标记「作废」，原始留痕不删除。
              </p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setManualOpen(true)} leftIcon={<PenLine className="size-4" />}>
                  打开录分窗口
                </Button>
                <Button variant="outline" onClick={() => setTab('settle')}>
                  去结算活动
                </Button>
              </div>
              <p className="flex items-start gap-1.5 text-[12px] text-fg-subtle">
                <Ban className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                作废为标记删除：分录仍保留在台账中，`voided=true` 后自动剔除总分。
              </p>
            </div>
          ) : (
            <SettlePanel classCode={classCode} onSettled={refreshScores} />
          )}
        </SectionBlock>
      ) : null}

      <ManualEntryDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        classCode={classCode}
        persons={persons.data?.items ?? []}
        personsLoading={persons.isLoading}
        onSuccess={refreshScores}
      />

      <Dialog
        open={Boolean(voidTarget)}
        onOpenChange={(open) => {
          if (!open) setVoidTarget(null);
        }}
        title="作废这条分录？"
        description="作废后原始分录保留在明细中（置灰显示），但不再计入总分与排名。该操作不可撤销。"
        dismissible={!voidEntry.isPending}
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => setVoidTarget(null)}
              disabled={voidEntry.isPending}
            >
              取消
            </Button>
            <Button
              variant="danger"
              loading={voidEntry.isPending}
              onClick={() => {
                if (voidTarget) voidEntry.mutate(voidTarget);
              }}
            >
              确认作废
            </Button>
          </>
        }
      >
        {voidTarget ? (
          <div className="space-y-1.5 rounded-[10px] bg-surface-2 p-3 text-[13px]">
            <p className="text-fg">{voidTarget.reason}</p>
            <p className="text-[12px] text-fg-subtle">
              {voidTarget.personSno} · {voidTarget.category} ·{' '}
              <span className={voidTarget.delta >= 0 ? 'text-success' : 'text-danger'}>
                {voidTarget.delta > 0 ? `+${voidTarget.delta}` : voidTarget.delta} 分
              </span>
            </p>
          </div>
        ) : null}
      </Dialog>
    </PageContainer>
  );
}
