/**
 * 报名平铺的数据聚合：**1 个活动列表 + N 个组别列表**（N = 开放活动数，一般 <5）。
 *
 * 为什么不用「每个活动一个卡片」：学生要先选活动才看到组别，等于多一道门。
 * 这里用 `useQueries` 并行拉所有活动的组别，在内存里摊平成一张表；
 * 请求数与原来（选一个活动拉一个）相同，没有 N+1 放大，
 * 而且摊平后「显示已满」「我的报名」都只是同一份数据的两种视图。
 */

import { useQueries, useQuery } from '@tanstack/react-query';
import type { ActivityRow } from '@/features/checkin/types';
import { signupApi } from './api';
import { rowKey, sortEntries, splitBoard, type BoardBuckets, type BoardEntry } from './board';
import { signupKeys } from './keys';

export interface SignupBoardState {
  activities: ActivityRow[];
  /** 跨活动摊平并排好序的全部组别 */
  entries: BoardEntry[];
  buckets: BoardBuckets;
  openCount: number;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  /** 有几个活动的组别没拉到（其余活动照常可用，不做整页失败） */
  failedCount: number;
  /** 实际请求数 = 1（活动列表）+ N（组别），便于核对没有放大 */
  requestCount: number;
  refetch: () => void;
}

export function useSignupBoard(classCode: string | null, canManage: boolean): SignupBoardState {
  const activitiesQuery = useQuery({
    queryKey: signupKeys.openActivities(classCode),
    queryFn: () => signupApi.listOpenActivities(classCode ?? undefined),
    enabled: Boolean(classCode),
  });

  const activities = activitiesQuery.data?.items ?? [];

  const groupQueries = useQueries({
    queries: activities.map((activity) => ({
      queryKey: signupKeys.groups(activity.id),
      queryFn: () => signupApi.groups(activity.id),
    })),
  });

  const flat: BoardEntry[] = [];
  activities.forEach((activity, index) => {
    const data = groupQueries[index]?.data;
    const limits = {
      maxGroups: data?.maxGroups ?? 0,
      myActiveCount: data?.myActiveCount ?? 0,
    };
    for (const group of data?.items ?? []) {
      flat.push({ key: rowKey(activity, group), activity, group, limits });
    }
  });

  const entries = sortEntries(flat);
  const buckets = splitBoard(entries, { canManage });
  const failedCount = groupQueries.filter((query) => query.isError).length;
  const groupsLoading = groupQueries.some((query) => query.isPending);

  return {
    activities,
    entries,
    buckets,
    openCount: buckets.openCount,
    isLoading: activitiesQuery.isLoading || (activities.length > 0 && groupsLoading),
    isError: activitiesQuery.isError,
    error: activitiesQuery.error,
    failedCount,
    requestCount: classCode ? 1 + activities.length : 0,
    refetch: () => {
      void activitiesQuery.refetch();
      for (const query of groupQueries) void query.refetch();
    },
  };
}
