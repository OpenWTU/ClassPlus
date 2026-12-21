/**
 * 单活动录取 / 候补名单榜（折叠卡，展开时按需拉取）。
 * 服务端只返回姓名与候补位次，不暴露学号与手机号。
 */

import { useQuery } from '@tanstack/react-query';
import { Trophy } from 'lucide-react';
import { useState } from 'react';
import { FoldCard } from '@/features/checkin/FoldCard';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { signupApi } from './api';
import { signupKeys } from './keys';
import type { RosterGroup } from './types';

function GroupRoster({ group }: { group: RosterGroup }) {
  const empty = group.confirmed.length === 0 && group.waitlist.length === 0;
  return (
    <div className="border-t border-border/60 pt-2.5 first:border-0 first:pt-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[13px] font-semibold text-fg">{group.name}</span>
        <span className="shrink-0 text-[11px] tabular-nums text-fg-subtle">
          已录 {group.confirmed.length} / {group.capacity}
          {group.waitlist.length > 0 ? ` · 候补 ${group.waitlist.length}` : ''}
        </span>
      </div>

      {empty ? <p className="mt-1 text-[11.5px] text-fg-subtle">暂无人报名</p> : null}

      {group.confirmed.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {group.confirmed.map((p, i) => (
            <span
              key={`c-${p.name}-${i}`}
              className="rounded-md bg-surface-2 px-2 py-0.5 text-[12px] text-fg"
            >
              {p.name ?? '（未知）'}
            </span>
          ))}
        </div>
      ) : null}

      {group.waitlist.length > 0 ? (
        <div className="mt-2">
          <p className="text-[11px] text-fg-subtle">候补队列</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {group.waitlist.map((p, i) => (
              <span
                key={`w-${p.name}-${i}`}
                className="rounded-md border border-border bg-surface px-2 py-0.5 text-[12px] text-fg-muted"
              >
                {p.name ?? '（未知）'}
                {p.waitSeq ? (
                  <span className="ml-1 text-[11px] text-fg-subtle">#{p.waitSeq}</span>
                ) : null}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function RosterCard({ activityId, defaultOpen = false }: { activityId: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);

  const rosterQuery = useQuery({
    queryKey: signupKeys.roster(activityId),
    queryFn: () => signupApi.roster(activityId),
    enabled: open && Boolean(activityId),
    staleTime: 30_000,
  });

  const data = rosterQuery.data;

  return (
    <FoldCard
      icon={Trophy}
      label="录取 / 候补名单"
      summary={
        open && !rosterQuery.isLoading && data
          ? data.total > 0
            ? `${data.total} 人`
            : '暂无人报名'
          : '展开查看'
      }
      open={open}
      onOpenChange={setOpen}
    >
      {rosterQuery.isLoading ? (
        <Skeleton className="mt-2 h-20 w-full rounded-card" />
      ) : rosterQuery.isError ? (
        <p className="mt-2 text-[12px] text-danger">{errorMessage(rosterQuery.error)}</p>
      ) : !data || data.items.length === 0 ? (
        <p className="mt-2 text-[12px] text-fg-subtle">该活动尚未配置组别。</p>
      ) : (
        <div className="mt-2 space-y-2.5">
          {data.items.map((group) => (
            <GroupRoster key={group.id} group={group} />
          ))}
        </div>
      )}
    </FoldCard>
  );
}
