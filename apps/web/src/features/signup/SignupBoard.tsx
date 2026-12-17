import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, Plus, Ticket, UserX } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FoldCard } from '@/features/checkin/FoldCard';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { signupApi } from './api';
import {
  activeMine,
  capacityText,
  groupAction,
  modeLabel,
  type BoardEntry,
  type GroupAction,
} from './board';
import { signupKeys } from './keys';
import { ACTIVE_STATUSES, REG_STATUS_META, formatDateTime, formatRange } from './meta';
import type { GroupsResponse, MySignupItem } from './types';
import { RosterCard } from './RosterCard';
import { useSignupBoard } from './useSignupBoard';

/** 取消确认框要的东西（组别表格和「我的报名」两个入口都收敛到这里） */
interface CancelTarget {
  registrationId: string;
  title: string;
  subtitle: string;
}

export interface SignupBoardProps {
  classCode: string | null;
  canManage: boolean;
  /** 班委：空态里的「新建报名活动」（弹窗由外层持有，避免两个 Dialog 实例） */
  onCreateActivity: () => void;
  /** 班委：有活动但没组别时，去「管理」段建组 */
  onOpenManage: () => void;
}

/**
 * 学生主视图：**不选活动，直接摊平所有能报的组别**。
 *
 * 三级降级：可报组别平铺 → 一个可报的都没有就一行说明 → 「我的报名」默认折叠。
 * 全程只有一个页面，报名成功后本行原地变成「已报名 · 取消」，不跳页、不动滚动位置。
 */
export function SignupBoard({ classCode, canManage, onCreateActivity, onOpenManage }: SignupBoardProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const board = useSignupBoard(classCode, canManage);

  const [showFull, setShowFull] = useState(false);
  const [mineOpen, setMineOpen] = useState(false);
  /** 以组别 id 记录在途请求：并发报名时先完成的请求不会把后一条的 loading 清掉 */
  const [pendingGroupIds, setPendingGroupIds] = useState<Set<string>>(() => new Set());
  /** 行内错误按组别 key 分别保存：并发提交多个组别时后返回的错误不会覆盖前一条 */
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [cancelTarget, setCancelTarget] = useState<CancelTarget | null>(null);

  const mineQuery = useQuery({
    queryKey: signupKeys.mine(classCode),
    queryFn: () => signupApi.mine(classCode ?? undefined),
    enabled: Boolean(classCode),
  });

  const myItems = mineQuery.data?.items ?? [];
  const myActive = myItems.filter((item) => ACTIVE_STATUSES.includes(item.status));
  const myPast = myItems.length - myActive.length;

  const register = useMutation({
    mutationFn: (entry: BoardEntry) => signupApi.register(entry.group.id),
    onMutate: (entry) => {
      setPendingGroupIds((prev) => {
        const next = new Set(prev);
        next.add(entry.group.id);
        return next;
      });
      setRowErrors((prev) => {
        if (!(entry.key in prev)) return prev;
        const next = { ...prev };
        delete next[entry.key];
        return next;
      });
    },
    onSuccess: (data, entry) => {
      /*
        原地换形态：直接把这条组别的 `mine` 写进缓存，卡片当场变成
        「已确认 / 候补中 · 取消」，不整页刷新、不动滚动位置。
        名额数字先用返回值保守修正，后台 invalidate 再用服务端口径对齐。
      */
      queryClient.setQueryData<GroupsResponse>(signupKeys.groups(entry.activity.id), (prev) => {
        if (!prev) return prev;
        const added = !data.idempotent;
        const activeAfter = ACTIVE_STATUSES.includes(data.status);
        const nextItems = prev.items.map((group) => {
          if (group.id !== entry.group.id) {
            /*
              互斥乐观缓存：同活动、同 mutexKey 的其它组别立即标上「已报 X，互斥」，
              不再等随后 invalidate 的 refetch（极短窗口内用户会看到可点的互斥组）。
            */
            if (
              activeAfter &&
              entry.group.mutexKey &&
              group.mutexKey === entry.group.mutexKey &&
              !group.mutexBlockedBy
            ) {
              return { ...group, mutexBlockedBy: entry.group.name };
            }
            return group;
          }
          const confirmed = group.confirmed + (added && data.status === 'confirmed' ? 1 : 0);
          const waitlist = group.waitlist + (added && data.status === 'waitlist' ? 1 : 0);
          const pending = group.pending + (added && data.status === 'pending' ? 1 : 0);
          return {
            ...group,
            mine: data,
            confirmed,
            waitlist,
            pending,
            remaining: Math.max(0, group.capacity - confirmed),
          };
        });
        return {
          ...prev,
          items: nextItems,
          // 上限按同一活动已占用的组别数重算，避免重复提交时多加一次
          myActiveCount: nextItems.filter((group) => activeMine(group)).length,
        };
      });
      void queryClient.invalidateQueries({ queryKey: signupKeys.minePrefix });
      void queryClient.invalidateQueries({ queryKey: signupKeys.rosterPrefix });
      void queryClient.invalidateQueries({ queryKey: signupKeys.activityPrefix });

      if (data.idempotent) {
        toast.info('你已报名过该组别', `${entry.activity.title} · ${entry.group.name}`);
      } else if (data.status === 'waitlist') {
        toast.warning('已加入候补队列', `位次 #${data.waitSeq ?? '—'}，有人取消时按顺序转正`);
      } else if (data.status === 'pending') {
        toast.success('已提交报名', '等待班委审核');
      } else {
        toast.success('报名成功', `${entry.activity.title} · ${entry.group.name}`);
      }
    },
    onError: (error, entry) => {
      // 行内红字，不弹 toast 抢焦点；按 key 合并，不覆盖其它组别的错误
      setRowErrors((prev) => ({ ...prev, [entry.key]: errorMessage(error) }));
    },
    onSettled: (_data, _error, entry) =>
      setPendingGroupIds((prev) => {
        if (!prev.has(entry.group.id)) return prev;
        const next = new Set(prev);
        next.delete(entry.group.id);
        return next;
      }),
  });

  const cancel = useMutation({
    mutationFn: (registrationId: string) => signupApi.cancel(registrationId),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: signupKeys.minePrefix });
      void queryClient.invalidateQueries({ queryKey: signupKeys.rosterPrefix });
      void queryClient.invalidateQueries({ queryKey: signupKeys.activityPrefix });
      toast.success(
        '已取消报名',
        data.promoted ? `候补的 ${data.promoted.personName} 已自动转正` : undefined,
      );
      setCancelTarget(null);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const askCancel = (item: MySignupItem) => {
    setCancelTarget({
      registrationId: item.id,
      title: `${item.activity.title} · ${item.group.name}`,
      subtitle: REG_STATUS_META[item.status]?.label ?? item.status,
    });
  };

  if (!classCode) {
    return (
      <Card>
        <EmptyState
          title="还没有选择班级"
          description="在右上角切换到一个班级工作区后即可查看可报的组别。"
        />
      </Card>
    );
  }

  const { buckets, activities } = board;
  // 只有「真的能点报名」的第一行用主色；已报名的行不算
  const firstActionableKey =
    buckets.main.find((entry) => {
      const kind = groupAction(entry, { canManage }).kind;
      return kind === 'open' || kind === 'waitlist';
    })?.key ?? null;

  return (
    <div className="space-y-5 pb-6">
      {!board.isLoading && !board.isError && board.failedCount > 0 ? (
        <div className="flex items-center justify-between gap-2 rounded-[10px] bg-surface-2 px-3 py-2">
          <p className="text-[12px] text-fg-muted">
            {board.failedCount} 个活动的组别没拉到，其余仍可报名
          </p>
          <Button variant="link" size="sm" className="h-11 shrink-0" onClick={board.refetch}>
            重试
          </Button>
        </div>
      ) : null}

      {board.isLoading ? (
        <Skeleton className="h-16 w-full rounded-card" />
      ) : board.isError ? (
        <Card className="flex flex-col items-center gap-2 py-10 text-center">
          <p className="text-[13px] font-medium text-fg">活动加载失败</p>
          <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(board.error)}</p>
          <Button variant="outline" size="sm" onClick={board.refetch}>
            重试
          </Button>
        </Card>
      ) : board.entries.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Ticket className="size-5" />}
            title={
              canManage
                ? activities.length === 0
                  ? '还没有开放报名的活动'
                  : '这些活动还没建组别'
                : '暂时没有可报名的'
            }
            description={
              canManage
                ? activities.length === 0
                  ? '发布一个报名活动（状态「进行中」）并建好组别，学生就能在这里直接报名。'
                  : '组别是报名的前提：在「管理」里新建组别，学生这边会立刻出现。'
                : '班委发布报名活动后，组别会直接列在这里，不用再选活动。'
            }
            action={
              canManage ? (
                activities.length === 0 ? (
                  <Button leftIcon={<Plus className="size-4" />} onClick={onCreateActivity}>
                    新建报名活动
                  </Button>
                ) : (
                  <Button leftIcon={<Plus className="size-4" />} onClick={onOpenManage}>
                    去管理建组别
                  </Button>
                )
              ) : undefined
            }
          />
        </Card>
      ) : (
        <>
          <section className="space-y-2.5">
            <div className="flex min-h-11 items-center justify-between gap-2">
              <h2 className="min-w-0 truncate text-[15px] font-semibold text-fg">
                {buckets.openCount > 0 ? `现在能报 ${buckets.openCount} 个组别` : '现在没有可报的组别'}
              </h2>
              {buckets.secondary.length > 0 ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={showFull}
                  onClick={() => setShowFull((value) => !value)}
                  className="-mr-2 inline-flex h-11 shrink-0 items-center gap-1.5 rounded-[10px] px-2 text-[12px] text-fg-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                >
                  <span
                    aria-hidden
                    className={cn(
                      'relative h-4 w-7 shrink-0 rounded-full transition-colors duration-150',
                      showFull ? 'bg-brand' : 'bg-border-strong',
                    )}
                  >
                    <span
                      className={cn(
                        'absolute top-0.5 size-3 rounded-full bg-surface shadow-card transition-[left] duration-150',
                        showFull ? 'left-3.5' : 'left-0.5',
                      )}
                    />
                  </span>
                  显示已满 {buckets.secondary.length}
                </button>
              ) : null}
            </div>

            {buckets.main.length === 0 ? (
              <Card>
                <EmptyState
                  size="sm"
                  icon={<Ticket className="size-4" />}
                  title="现在没有可报的组别"
                  description={
                    buckets.secondary.length > 0
                      ? `${buckets.secondary.length} 个已满或已结束，点右上「显示已满」可以看`
                      : '等班委放出新的组别，这里会第一时间出现'
                  }
                />
              </Card>
            ) : (
              <ul className="space-y-2.5">
                {buckets.main.map((entry) => (
                  <li key={entry.key}>
                    <BoardRow
                      entry={entry}
                      canManage={canManage}
                      primary={entry.key === firstActionableKey}
                      pending={pendingGroupIds.has(entry.group.id)}
                      error={rowErrors[entry.key] ?? null}
                      onRegister={() => register.mutate(entry)}
                      onCancel={(registrationId, action) =>
                        setCancelTarget({
                          registrationId,
                          title: `${entry.activity.title} · ${entry.group.name}`,
                          subtitle: action.mineStatus ? (REG_STATUS_META[action.mineStatus]?.label ?? '') : '',
                        })
                      }
                    />
                  </li>
                ))}
              </ul>
            )}

            {showFull && buckets.secondary.length > 0 ? (
              <div className="space-y-2.5 pt-1">
                <p className="px-1 text-[11px] text-fg-subtle">已满 / 已结束</p>
                <ul className="space-y-2.5">
                  {buckets.secondary.map((entry) => (
                    <li key={entry.key}>
                      <BoardRow
                        entry={entry}
                        canManage={canManage}
                        primary={false}
                        pending={false}
                        error={rowErrors[entry.key] ?? null}
                        onRegister={() => register.mutate(entry)}
                        onCancel={() => undefined}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>

          {/*
            录取 / 候补名单（旧站 public_roster 的迁移）。
            放在「我的报名」之前：先看整体战况，再看自己那几条。
          */}
          {board.activities.length > 0 ? <RosterCard activities={board.activities} /> : null}

          {/* 我的报名（设计方案 §四）：收进 FoldCard，摘要直接报条数 */}
          <section>
            <FoldCard
              icon={ClipboardList}
              label="我的报名"
              summary={myActive.length > 0 ? `${myActive.length} 条` : undefined}
              open={mineOpen}
              onOpenChange={setMineOpen}
            >
              {
              mineQuery.isLoading ? (
                <Skeleton className="mt-2 h-16 w-full rounded-card" />
              ) : mineQuery.isError ? (
                <div className="mt-2 flex items-center justify-between gap-2 rounded-[10px] bg-surface-2 px-3 py-2">
                  <p className="text-[12px] text-fg-muted">{errorMessage(mineQuery.error)}</p>
                  <Button variant="link" size="sm" className="h-11 shrink-0" onClick={() => void mineQuery.refetch()}>
                    重试
                  </Button>
                </div>
              ) : myActive.length === 0 ? (
                <EmptyState
                  size="sm"
                  icon={<ClipboardList className="size-4" />}
                  title="还没有报名记录"
                  description="上面每个组别点一下就能报，报完这里会显示状态。"
                />
              ) : (
                <ul className="mt-2 space-y-2">
                  {myActive.map((item) => {
                    const statusMeta = REG_STATUS_META[item.status];
                    return (
                      <li key={item.id}>
                        <Card padding="sm" className="flex items-center gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
                              <span className="truncate">{item.group.name}</span>
                              <Badge tone={statusMeta?.tone ?? 'neutral'} dot>
                                {statusMeta?.label ?? item.status}
                              </Badge>
                            </p>
                            <p className="mt-0.5 truncate text-[11px] text-fg-subtle">
                              {item.activity.title} · {formatDateTime(item.createdAt)}
                              {item.status === 'waitlist' && item.waitSeq ? ` · 候补位次 #${item.waitSeq}` : ''}
                            </p>
                          </div>
                          <Button
                            variant="ghost"
                            className="h-11 shrink-0 text-danger hover:text-danger"
                            leftIcon={<UserX className="size-3.5" />}
                            onClick={() => askCancel(item)}
                          >
                            取消
                          </Button>
                        </Card>
                      </li>
                    );
                  })}
                </ul>
              )}
              {myOpenHint(myPast, mineOpen)}
            </FoldCard>
          </section>
        </>
      )}

      <Dialog
        open={Boolean(cancelTarget)}
        onOpenChange={(open) => {
          if (!open) setCancelTarget(null);
        }}
        title="取消报名？"
        description={
          cancelTarget ? `${cancelTarget.title}（${cancelTarget.subtitle}）` : undefined
        }
        dismissible={!cancel.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCancelTarget(null)} disabled={cancel.isPending}>
              保留
            </Button>
            <Button
              variant="danger"
              loading={cancel.isPending}
              onClick={() => cancelTarget && cancel.mutate(cancelTarget.registrationId)}
            >
              确认取消
            </Button>
          </>
        }
      >
        <ul className="list-disc space-y-1 pl-5 text-[12px] leading-relaxed text-fg-muted">
          <li>取消「已确认」的报名会释放名额，候补队首自动转正。</li>
          <li>取消「候补中」的报名会让后面的同学位次前移。</li>
          <li>被拒绝 / 已取消的记录会留在明细里，可以重新报名。</li>
        </ul>
      </Dialog>
    </div>
  );
}

/** 已取消/被拒绝的历史只报个数，不再铺一屏 */
function myOpenHint(past: number, expanded: boolean) {
  if (expanded || past <= 0) return null;
  return <p className="mt-1 px-1 text-[11px] text-fg-subtle">另有 {past} 条已结束或已取消的记录</p>;
}

interface BoardRowProps {
  entry: BoardEntry;
  canManage: boolean;
  /** 最需要现在处理的那一条才用主色，其余用 soft，避免一屏五个蓝按钮 */
  primary: boolean;
  pending: boolean;
  error: string | null;
  onRegister: () => void;
  onCancel: (registrationId: string, action: GroupAction) => void;
}

function BoardRow({ entry, canManage, primary, pending, error, onRegister, onCancel }: BoardRowProps) {
  const action = groupAction(entry, { canManage });
  const { group, activity } = entry;
  const mineMeta = action.mineStatus ? REG_STATUS_META[action.mineStatus] : null;
  const registrationId = group.mine?.id ?? '';

  return (
    <Card
      padding="sm"
      className={cn(
        'flex items-center gap-3 transition-colors',
        action.kind === 'mine' && 'bg-surface-2',
        (action.kind === 'full' || action.kind === 'closed') && 'opacity-70',
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[15px] font-semibold text-fg">{group.name}</span>
          {mineMeta ? (
            <Badge tone={mineMeta.tone} dot>
              {/*
                候补位次要常驻显示。原来只有报名成功那一瞬间的 toast 里有
                「位次 #1」，之后卡片上只剩「候补中」—— 学生想知道自己排第几
                只能再点进「我的报名」。旧报名站是常驻「候补第 N 位」的。
              */}
              {mineMeta.label}
              {action.mineStatus === 'waitlist' && group.mine?.waitSeq
                ? ` #${group.mine.waitSeq}`
                : ''}
            </Badge>
          ) : (
            <Badge tone="outline">{modeLabel(group)}</Badge>
          )}
        </div>
        <p className="mt-0.5 truncate text-[12px] text-fg-muted">
          {activity.title} · {formatRange(activity.startAt, activity.endAt)}
        </p>
        <p className="mt-0.5 truncate text-[11px] text-fg-subtle">
          {capacityText(group)}
          {action.kind === 'waitlist' ? ' · 点了直接进候补' : ''}
          {action.kind === 'closed' ? ' · 报名已结束' : ''}
        </p>
        {error ? <p className="mt-1 text-[12px] leading-snug text-danger">{error}</p> : null}
      </div>

      {action.kind === 'mine' ? (
        // 极少数情况下 `mine` 没带 id（缓存被裁剪），那就只显示状态，取消走「我的报名」
        registrationId ? (
          <Button
            variant="ghost"
            className="h-11 shrink-0 px-2.5 text-danger hover:text-danger"
            leftIcon={<UserX className="size-3.5" />}
            onClick={() => onCancel(registrationId, action)}
          >
            取消
          </Button>
        ) : null
      ) : (
        <Button
          variant={primary ? 'primary' : 'soft'}
          className="h-11 shrink-0 px-3 text-[13px]"
          disabled={action.disabled}
          loading={pending}
          onClick={onRegister}
        >
          {action.label}
        </Button>
      )}
    </Card>
  );
}
