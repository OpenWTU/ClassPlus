import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Calculator, PenLine, Trophy } from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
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

/** 与他人/后端一致的角色等级口径（shared 的 roleRank，前端本地副本） */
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

/**
 * 班级排行：后端没有直接给「全班 rank 列表」，这里按 /score/ledger 逐页聚合
 * 每个 personSno 的有效分录（作废行不计），再与花名册映射姓名。
 */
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

/**
 * 班级排名。
 *
 * 权限在服务端裁剪：班委看全班，同学只看「前 10 名 + 自己」。
 * 原来这里是前端逐页拉 `/score/ledger` 自己聚合 —— 20 多次请求，
 * 而且把全班流水都发到了浏览器。
 */
async function fetchRanking(classCode: string): Promise<RankingResponse> {
  return api.get<RankingResponse>('/score/ranking', { query: { classCode } });
}

/** 受保护路由：积分 `/score` */
export function ScorePage() {
  const { user, currentWorkspace, platform } = useAuth();
  const classCode = useClassCode();
  const toast = useToast();
  const queryClient = useQueryClient();

  const rank = platform ? 5 : ROLE_RANK[currentWorkspace?.role ?? 'guest'] ?? 1;
  /** 班委及以上：录分、作废、结算（内容操作） */
  const canOfficer = rank >= 2;

  const [page, setPage] = useState(1);
  const [manualOpen, setManualOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<ScoreEntry | null>(null);
  const [tab, setTab] = useState<'manual' | 'settle'>('manual');

  // 切换班级后上一页的分页号可能超出新班级的总页数，明细会拿到空页；
  // 回到第一页，与请假列表的做法一致。
  useEffect(() => {
    setPage(1);
  }, [classCode]);

  /* ------------------------------- 我的积分 ------------------------------- */
  const me = useQuery({
    queryKey: queryKeys.scoreMe(classCode),
    queryFn: () =>
      api.get<ScoreMeResponse>('/score/me', {
        query: { classCode: classCode ?? undefined, limit: 500 },
      }),
    enabled: Boolean(classCode),
  });

  /* ------------------------------- 我的明细 ------------------------------- */
  // 传 sno=自己：学生视角后端本来只返回自己，班委视角则收窄到「我」
  const ledger = useQuery({
    queryKey: queryKeys.scoreLedger(classCode, page),
    queryFn: () =>
      api.get<ScoreLedgerResponse>('/score/ledger', {
        query: {
          classCode: classCode ?? undefined,
          page,
          size: LEDGER_PAGE_SIZE,
          sno: user?.sno ?? undefined,
        },
      }),
    enabled: Boolean(classCode && user?.sno),
  });

  /**
   * 走势图要画全量累计，但 `/score/me` 最多只返回 500 条分录。
   * 分录达到上限时改用 `/score/ledger` 逐页取齐本人全部历史（含作废行，
   * 由 buildTrend 过滤），否则折线的「累计」起点会从第 500 条之后的残段开始。
   * 不足 500 条时该查询保持关闭，不增加请求。
   */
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
        // 翻页期间有新分录插入时，偏移页会重复上一页末条；去重后没有新增就停。
        if (all.length === before) break;
        trendPage += 1;
      }
      return all;
    },
    enabled: Boolean(classCode && user?.sno && needsFullTrend),
  });

  /* ------------------------------ 班级排行榜 ------------------------------ */
  const ranking = useQuery({
    queryKey: queryKeys.scoreRanking(classCode),
    queryFn: () => fetchRanking(classCode as string),
    // 同学也能看榜单（服务端只给前 10 + 自己），所以不再限 canOfficer
    enabled: Boolean(classCode),
  });

  /* --------------------------- 花名册（录分选人） --------------------------- */
  const persons = useQuery({
    queryKey: ['identity', classCode, 'picker'],
    queryFn: async () => {
      const items: PersonOption[] = [];
      const seen = new Set<string>();
      let personsPage = 1;
      let total = 0;
      // 录分选人必须覆盖整个花名册；接口单页最多 200 人，超过时逐页取完。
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

  /** 积分相关的所有缓存（['score', classCode] 前缀统一失效） */
  const refreshScores = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.score(classCode) });
  }, [queryClient, classCode]);

  /* -------------------------------- 作废分录 -------------------------------- */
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

  // 总数降到 500 以下后不能再沿用上一次的完整历史缓存（可能含刚被作废的分录）。
  const entries = needsFullTrend ? trendEntries.data ?? me.data?.entries : me.data?.entries;
  const trendBusy = needsFullTrend && (trendEntries.isLoading || trendEntries.isFetching);

  return (
    <div className="space-y-4">
      <PageHeader
        compact
        title="积分"
        description={
          currentWorkspace
            ? `${currentWorkspace.name} · ${
                canOfficer
                  ? '班委视角：可录分、作废与结算'
                  : '我的积分与班级排名'
              }`
            : '还没有绑定班级工作区'
        }
        actions={
          canOfficer ? (
            <Button
              onClick={() => {
                setTab('manual');
                setManualOpen(true);
              }}
              leftIcon={<PenLine className="size-4" />}
            >
              手工录分
            </Button>
          ) : null
        }
      />

      {/*
        学生来这页只想知道「我多少分、排第几」——这两件事压成一条横向 KPI。

        原来是复用签到结论屏的 `StatusCard`：64px 图标圆盘 + 16px 状态词 +
        40px 大数字 + 说明 + `border-2`，在桌面撑到 205px 高，
        一屏只装得下「25」和一个名次，下面的走势图被推到首屏之外；
        暗色下 `tone="brand"` 的 `bg-brand-soft` 又变成一块饱和蓝底，
        整页最重的色块压在一句「仅统计未作废分录」上。

        现在：图标缩到 44px、分数 28px、名次右对齐一行 —— 约 76px 高，
        同样的信息，首屏能把走势图带出来。
      */}
      <Card padding="none" className="overflow-hidden border-brand/25 bg-brand-soft/50">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5">
          <span
            className="flex size-11 shrink-0 items-center justify-center rounded-[12px] bg-brand text-brand-fg"
            aria-hidden
          >
            <Trophy className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="text-[12px] text-fg-muted">我的积分</p>
            <p className="flex items-baseline gap-1">
              <span className="text-[28px] font-semibold leading-none tabular-nums text-fg">
                {me.isLoading ? '…' : formatInt(me.data?.total ?? 0)}
              </span>
              <span className="text-[12px] text-fg-subtle">分</span>
            </p>
          </div>
          <div className="ml-auto min-w-0 text-right">
            <p className="truncate text-[13px] font-semibold text-brand">
              {me.data?.rank ? `班级第 ${me.data.rank} 名` : '还没有排名数据'}
            </p>
            <p className="truncate text-[11px] text-fg-subtle">
              {me.data?.rank && me.data.ranked ? `共 ${me.data.ranked} 人 · ` : ''}
              仅统计未作废分录
            </p>
          </div>
        </div>
      </Card>

      {me.error ? (
        <Card padding="sm" className="border-danger/40 bg-danger-soft/40">
          <p className="text-[13px] text-danger">{errorMessage(me.error, '积分加载失败')}</p>
        </Card>
      ) : null}

      {/* 走势 + 排行榜 */}
      <div className="grid gap-4 lg:grid-cols-[1.55fr_1fr]">
        <Card className="flex flex-col">
          <div className="mb-2 flex items-start justify-between gap-2">
            <div>
              {/* 上面那张 KPI 已经叫「我的积分」了，这里换成走势图自己的名字，避免同屏两个同名标题 */}
              <h3 className="text-fg">积分走势</h3>
              <p className="mt-0.5 text-[12px] text-fg-muted">按日期累计的走势（不含作废分录）</p>
            </div>
            {me.data ? <Badge tone="brand">{formatInt(me.data.total)} 分</Badge> : null}
          </div>
          {needsFullTrend && !trendBusy && trendEntries.isError ? (
            <p className="mb-2 rounded-[8px] bg-danger-soft px-3 py-2 text-[12px] text-danger">
              {errorMessage(trendEntries.error, '完整走势加载失败')}
              {trendEntries.data ? '，当前显示上次结果。' : '，当前仅显示最近 500 条分录。'}
            </p>
          ) : null}
          <div className="flex min-h-[220px] flex-1 flex-col">
            <ScoreTrendChart entries={entries} loading={me.isLoading || trendBusy} />
          </div>
        </Card>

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

      {/* 明细 */}
      <div className="space-y-2">
        <div className="flex items-end justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-semibold text-fg">积分明细</h2>
            <p className="mt-0.5 text-[12px] text-fg-muted">
              作废记录保留并置灰；学生只能看到自己的明细。
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={() => void ledger.refetch()} loading={ledger.isFetching}>
            刷新
          </Button>
        </div>
        <ScoreLedgerTable
          data={ledger.data}
          loading={ledger.isLoading}
          error={ledger.error ? errorMessage(ledger.error, '明细加载失败') : null}
          onRetry={() => void ledger.refetch()}
          page={page}
          size={LEDGER_PAGE_SIZE}
          onPageChange={setPage}
          canVoid={canOfficer}
          onVoid={setVoidTarget}
          voidingId={voidEntry.isPending ? (voidTarget?.id ?? null) : null}
        />
      </div>

      {/* 班委/班长操作 */}
      {canOfficer ? (
        <Card>
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-1.5 text-fg">
                <Calculator className="size-4 text-fg-subtle" aria-hidden />
                班委操作
              </h3>
              <p className="mt-0.5 text-[12px] text-fg-muted">
                {canOfficer
                  ? '录分与结算都会立即写入分录；结算可重复执行，不会重复计分。'
                  : '录分、作废与结算需要班委权限，可查看明细与排行榜。'}
              </p>
            </div>
            <Badge tone={canOfficer ? 'brand' : 'neutral'}>{canOfficer ? '班委权限' : '只读'}</Badge>
          </div>

          <Tabs
            variant="pill"
            items={[
              { value: 'manual', label: '手工录分' },
              { value: 'settle', label: '活动结算' },
            ]}
            value={tab}
            onChange={(next) => setTab(next as 'manual' | 'settle')}
            className="mb-3 w-fit"
          />

          {tab === 'manual' ? (
            <div className="space-y-2.5">
              <p className="text-[13px] leading-relaxed text-fg-muted">
                给某位同学写入一条独立分录（可正可负）：选人 → 填分值 → 写事由。
                录错可以在上方明细里「作废」，原始记录不会被删除。
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => setManualOpen(true)}
                  disabled={!canOfficer}
                  leftIcon={<PenLine className="size-4" />}
                >
                  打开录分窗口
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setTab('settle');
                  }}
                >
                  去结算活动
                </Button>
              </div>
              <p className="flex items-start gap-1.5 text-[12px] text-fg-subtle">
                <Ban className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                作废是「标记」而非删除：分录行仍在，`voided=true` 后不再计入总分。
              </p>
            </div>
          ) : (
            <SettlePanel classCode={classCode} onSettled={refreshScores} />
          )}
        </Card>
      ) : null}

      <ManualEntryDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        classCode={classCode}
        persons={persons.data?.items ?? []}
        personsLoading={persons.isLoading}
        onSuccess={refreshScores}
      />

      {/* 作废确认（不用 confirm()） */}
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
    </div>
  );
}
