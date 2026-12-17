/**
 * 录取 / 候补名单榜 —— 旧报名站 `public_roster_list` 的迁移。
 *
 * ## 为什么是折叠卡而不是独立页
 *
 * 名单是**低频但要看**的信息：报完名想确认"我排第几"、开班前想知道"都谁报了"。
 * 独立页要多一次导航，常驻展开又会把「现在能报什么」挤下去。
 *
 * ## 为什么展开才拉
 *
 * 名单是全班的报名明细，体积随人数线性长。折着的时候一条请求都不发，
 * 展开时按活动并行拉（一般 1–3 个活动），和看板本身的数据互不影响。
 *
 * ## 为什么没有"公开/不公开"开关
 *
 * 旧站有 `events.public_roster`，但那是给**匿名访客**的活动页用的。
 * 这里的页面全在登录态内，服务端只要求"登入且属于本班"，
 * 多一个开关只会变成一个没人记得去勾的坑。
 */

import { useQueries } from '@tanstack/react-query';
import { Trophy } from 'lucide-react';
import { useState } from 'react';
import { FoldCard } from '@/features/checkin/FoldCard';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import type { ActivityRow } from '@/features/checkin/types';
import { signupApi } from './api';
import { signupKeys } from './keys';
import type { RosterGroup } from './types';

/** 一个组别的两段名单：已录取（按报名先后）+ 候补（按位次） */
function GroupRoster({ group }: { group: RosterGroup }) {
  const empty = group.confirmed.length === 0 && group.waitlist.length === 0;
  return (
    <div className="border-t border-border/60 pt-2 first:border-0 first:pt-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[13px] font-semibold text-fg">{group.name}</span>
        <span className="shrink-0 text-[11px] text-fg-subtle">
          容量 {group.capacity}
        </span>
      </div>

      {empty ? (
        <p className="mt-1 text-[11px] text-fg-subtle">还没有人报名</p>
      ) : null}

      {group.confirmed.length > 0 ? (
        <div className="mt-1.5">
          <p className="text-[11px] text-fg-subtle">已录取 · {group.confirmed.length} 人</p>
          <div className="mt-1 flex flex-wrap gap-1">
            {group.confirmed.map((p, i) => (
              <span
                key={`c-${p.name}-${i}`}
                className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[12px] text-fg"
              >
                {p.name ?? '（未知）'}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {group.waitlist.length > 0 ? (
        <div className="mt-1.5">
          <p className="text-[11px] text-fg-subtle">候补 · {group.waitlist.length} 人</p>
          <div className="mt-1 flex flex-wrap gap-1">
            {group.waitlist.map((p, i) => (
              <span
                key={`w-${p.name}-${i}`}
                className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[12px] text-fg-muted"
              >
                {p.name ?? '（未知）'}
                {/*
                  位次必须跟着名字走。旧站是「张三 第 1 位」，
                  少了它候补名单就只是一堆名字，看不出顺序。
                */}
                {p.waitSeq ? <span className="ml-1 text-[11px] text-fg-subtle">第 {p.waitSeq} 位</span> : null}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function RosterCard({ activities }: { activities: ActivityRow[] }) {
  const [open, setOpen] = useState(false);

  /*
    折叠时不建 query（`enabled: false` 而不是空数组），
    这样展开/收起来回切换不会丢缓存，也不会在收起时偷偷请求。
  */
  const queries = useQueries({
    queries: activities.map((activity) => ({
      queryKey: signupKeys.roster(activity.id),
      queryFn: () => signupApi.roster(activity.id),
      enabled: open,
      staleTime: 30_000,
    })),
  });

  const total = open
    ? queries.reduce((n, q) => n + (q.data?.total ?? 0), 0)
    : 0;
  const loading = open && queries.some((q) => q.isLoading);

  return (
    <section>
      <FoldCard
        icon={Trophy}
        label="录取 / 候补名单"
        summary={open && !loading ? (total > 0 ? `${total} 人` : '还没有人报名') : undefined}
        open={open}
        onOpenChange={setOpen}
      >
        {loading ? (
          <Skeleton className="mt-2 h-20 w-full rounded-card" />
        ) : activities.length === 0 ? (
          <p className="mt-2 text-[12px] text-fg-subtle">还没有开放报名的活动。</p>
        ) : (
          <div className="mt-2 space-y-3">
            {activities.map((activity, index) => {
              const q = queries[index];
              const data = q?.data;
              return (
                <div key={activity.id}>
                  <p className="mb-1.5 text-[12px] font-medium text-fg-muted">{activity.title}</p>
                  {q?.isError ? (
                    <p className="text-[12px] text-danger">{errorMessage(q.error)}</p>
                  ) : !data || data.items.length === 0 ? (
                    <p className="text-[12px] text-fg-subtle">还没有建组别。</p>
                  ) : (
                    <div className="space-y-2">
                      {data.items.map((group) => (
                        <GroupRoster key={group.id} group={group} />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </FoldCard>
    </section>
  );
}
