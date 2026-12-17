import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Search, UserPlus, Users } from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import { StatCard } from '@/components/StatCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { CreateMemberDialog } from '@/features/member/CreateMemberDialog';
import { MemberDetailDialog } from '@/features/member/MemberDetailDialog';
import { MemberEditDialog } from '@/features/member/MemberEditDialog';
import { MemberTable } from '@/features/member/MemberTable';
import {
  MEMBER_PAGE_SIZE,
  type IdentityStats,
  type Paged,
  type PersonItem,
} from '@/features/member/types';
import { api, errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { queryKeys } from '@/lib/query';

/** 受保护路由：成员 `/members` */
export function MembersPage() {
  const { currentWorkspace, canManage, refreshMe } = useAuth();
  const classCode = useClassCode();
  const queryClient = useQueryClient();

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [editTarget, setEditTarget] = useState<PersonItem | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  /** 点成员姓名看详情（含 extras 扩展字段） */
  const [detailSno, setDetailSno] = useState<string | null>(null);

  // 搜索防抖 300ms
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  // 换班回到第一页，并关掉仍指向旧班成员的弹窗（编辑/新建/详情提交会带新 classCode）
  useEffect(() => {
    setPage(1);
    setSearch('');
    setQuery('');
    setEditTarget(null);
    setCreateOpen(false);
    setDetailSno(null);
  }, [classCode]);

  const members = useQuery({
    queryKey: queryKeys.members(classCode, page, query),
    queryFn: () =>
      api.get<Paged<PersonItem>>('/identity/persons', {
        query: {
          classCode: classCode ?? undefined,
          page,
          size: MEMBER_PAGE_SIZE,
          q: query || undefined,
        },
      }),
    enabled: Boolean(classCode),
  });

  const stats = useQuery({
    queryKey: queryKeys.identityStats(classCode),
    queryFn: () =>
      api.get<IdentityStats>('/identity/stats', {
        query: { classCode: classCode ?? undefined },
      }),
    enabled: Boolean(classCode),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['members', classCode] });
    // 成员详情（含 role/duty/status）与指派下拉都挂在 ['identity', ...] 下
    void queryClient.invalidateQueries({ queryKey: ['identity', classCode] });
    void queryClient.invalidateQueries({ queryKey: ['identity', 'person'] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.identityStats(classCode) });
    // 改到自己（降级/升职）后，顶栏与页面权限来自 /auth/me，必须一起重拉
    void refreshMe();
  };

  const total = stats.data?.members ?? members.data?.total ?? 0;

  return (
    <div className="space-y-4">
      <PageHeader
        compact
        title="成员"
        description={
          currentWorkspace
            ? `${currentWorkspace.name} 花名册 · ${canManage ? '班长可改角色/职务/状态' : '仅班长可编辑'}`
            : '还没有绑定班级工作区'
        }
        actions={
          <>
            {/*
              这里原来还有一个「切换班级」下拉 —— 但顶栏右上角**已经有一个**
              工作区切换器，同一屏两份，改哪个都会让人怀疑是不是两个不同的作用域。

              实测 320px 上更糟：13rem 的下拉 + 刷新 + 新增成员 三个动作
              在 compact 页头里换行，标题、下拉、按钮、描述堆成四行。
              顶栏那个是全局的、每页都在，留它；这里撤掉。
            */}
            <Button
              variant="ghost"
              size="icon"
              aria-label="刷新"
              onClick={() => void members.refetch()}
            >
              <RefreshCw className={members.isFetching ? 'size-4 animate-cp-spin' : 'size-4'} />
            </Button>
            {canManage ? (
              <Button onClick={() => setCreateOpen(true)} leftIcon={<UserPlus className="size-4" />}>
                新增成员
              </Button>
            ) : null}
          </>
        }
      />

      {/* 统计 */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard
          label="总人数"
          value={stats.isLoading ? '…' : total}
          unit="人"
          icon={<Users className="size-4" aria-hidden />}
          hint={query ? `搜索命中 ${members.data?.total ?? 0} 条` : undefined}
        />
        <StatCard
          label="在读"
          value={stats.isLoading ? '…' : (stats.data?.active ?? 0)}
          unit="人"
          tone="success"
        />
        <StatCard
          label="班委"
          value={stats.isLoading ? '…' : (stats.data?.officers ?? 0)}
          unit="人"
          tone="accent"
        />
        <StatCard
          label="班长"
          value={stats.isLoading ? '…' : (stats.data?.admins ?? 0)}
          unit="人"
          tone="warning"
        />
        <StatCard
          label="离班"
          value={stats.isLoading ? '…' : (stats.data?.left ?? 0)}
          unit="人"
          tone="danger"
          /* 5 张卡在手机 2 列网格里会余下 1 张挂在左下角；让它占满整行更像有意为之。
             ≥sm 是 3 列 / ≥lg 是 5 列，都不需要跨列。 */
          className="col-span-2 sm:col-span-1"
        />
      </div>

      {stats.error ? (
        <Card padding="sm" className="border-danger/40 bg-danger-soft/40">
          <p className="text-[13px] text-danger">{errorMessage(stats.error, '统计加载失败')}</p>
        </Card>
      ) : null}

      {/* 搜索 + 列表 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[12rem] flex-1">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索学号或姓名…"
            aria-label="搜索学号或姓名"
            leftSlot={<Search className="size-4" aria-hidden />}
          />
        </div>
        {query ? (
          <Badge tone="brand">
            搜索：{query}
            <button
              type="button"
              className="ml-1 text-brand hover:underline"
              onClick={() => setSearch('')}
            >
              清除
            </button>
          </Badge>
        ) : null}
        {!canManage ? <Badge tone="neutral">只读</Badge> : null}
      </div>

      <MemberTable
        data={members.data}
        loading={members.isLoading}
        error={members.error ? errorMessage(members.error, '花名册加载失败') : null}
        onRetry={() => void members.refetch()}
        page={page}
        size={MEMBER_PAGE_SIZE}
        onPageChange={setPage}
        canEdit={canManage}
        onEdit={setEditTarget}
        onDetail={(person) => setDetailSno(person.sno)}
      />

      {/*
        原文：「列表口径：membership 为 active 的成员（离班的人仍会显示，统计里单列）；
        角色写回用对外名 class_admin / class_officer / student / guest。」
        —— 数据库字段名 + 枚举字面量，是给改代码的人看的，不是给班长看的。
        换成一句他能用的话：离班的人还在表里、统计里单独算。
      */}
      <p className="px-1 text-[11px] leading-relaxed text-fg-subtle">
        离班的同学仍会留在花名册里，只是在统计中单独计数，方便核对与恢复。
      </p>

      <MemberDetailDialog
        open={Boolean(detailSno)}
        onOpenChange={(open) => { if (!open) setDetailSno(null); }}
        sno={detailSno}
      />

      <MemberEditDialog
        open={Boolean(editTarget)}
        onOpenChange={(open) => {
          if (!open) setEditTarget(null);
        }}
        person={editTarget}
        classCode={classCode}
        onSuccess={refresh}
      />

      <CreateMemberDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        classCode={classCode}
        className={currentWorkspace?.name}
        onSuccess={refresh}
      />
    </div>
  );
}
