import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderTree, RefreshCw, Search, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import {
  Badge,
  Button,
  FilterBar,
  InlineNotice,
  Input,
  MetricStrip,
  PageContainer,
} from '@/components/ui';
import { CreateMemberDialog } from '@/features/member/CreateMemberDialog';
import { MemberDetailDialog } from '@/features/member/MemberDetailDialog';
import { MemberEditDialog } from '@/features/member/MemberEditDialog';
import { MemberTable } from '@/features/member/MemberTable';
import { OrgTreeDialog } from '@/features/member/OrgTreeDialog';
import {
  MEMBER_PAGE_SIZE,
  type IdentityStats,
  type Paged,
  type PersonItem,
} from '@/features/member/types';
import { api, errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { queryKeys } from '@/lib/query';

/** 受保护路由：成员 `/members`（全端响应式重构版 + 补齐组织架构树） */
export function MembersPage() {
  const { currentWorkspace, canManage, refreshMe } = useAuth();
  const classCode = useClassCode();
  const queryClient = useQueryClient();

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [editTarget, setEditTarget] = useState<PersonItem | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailSno, setDetailSno] = useState<string | null>(null);
  const [orgOpen, setOrgOpen] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search]);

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
    void queryClient.invalidateQueries({ queryKey: ['identity', classCode] });
    void queryClient.invalidateQueries({ queryKey: ['identity', 'person'] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.identityStats(classCode) });
    void refreshMe();
  };

  const total = stats.data?.members ?? members.data?.total ?? 0;

  return (
    <PageContainer>
      <PageHeader
        title="成员"
        description={
          currentWorkspace
            ? `${currentWorkspace.name} 花名册 · ${canManage ? '班长可维护角色、职务与状态' : '可查阅同学与班委分工'}`
            : '还没有绑定班级工作区'
        }
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setOrgOpen(true)}
              leftIcon={<FolderTree className="size-3.5" />}
            >
              组织架构
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="刷新"
              onClick={() => void members.refetch()}
            >
              <RefreshCw className={members.isFetching ? 'size-4 animate-cp-spin' : 'size-4'} />
            </Button>
            {canManage ? (
              <Button
                size="sm"
                onClick={() => setCreateOpen(true)}
                leftIcon={<UserPlus className="size-3.5" />}
              >
                新增成员
              </Button>
            ) : null}
          </>
        }
      />

      <MetricStrip
        columns={4}
        items={[
          {
            key: 'total',
            label: '班级总人数',
            value: stats.isLoading ? '…' : total,
            hint: query ? `命中 ${members.data?.total ?? 0} 人` : `离班 ${stats.data?.left ?? 0} 人`,
          },
          {
            key: 'active',
            label: '在读成员',
            value: stats.isLoading ? '…' : (stats.data?.active ?? 0),
            tone: 'success',
            hint: '正常考勤',
          },
          {
            key: 'officers',
            label: '班委人数',
            value: stats.isLoading ? '…' : (stats.data?.officers ?? 0),
            tone: 'brand',
            hint: '协作管理',
          },
          {
            key: 'admins',
            label: '班长人数',
            value: stats.isLoading ? '…' : (stats.data?.admins ?? 0),
            tone: 'warning',
            hint: '最高权限',
          },
        ]}
      />

      {stats.error ? (
        <InlineNotice tone="danger">{errorMessage(stats.error, '统计加载失败')}</InlineNotice>
      ) : null}

      <FilterBar
        actions={
          <div className="flex items-center gap-2">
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
            {!canManage ? <Badge tone="neutral">只读视图</Badge> : null}
          </div>
        }
      >
        <div className="min-w-[13rem] flex-1 sm:max-w-sm">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索学号或姓名…"
            aria-label="搜索学号或姓名"
            leftSlot={<Search className="size-4" aria-hidden />}
          />
        </div>
      </FilterBar>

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

      <p className="px-1 text-[11.5px] leading-relaxed text-fg-subtle">
        离班的同学仍会留在花名册里，只是在统计中单独计数，方便核对与恢复。
      </p>

      <OrgTreeDialog open={orgOpen} onClose={() => setOrgOpen(false)} />

      <MemberDetailDialog
        open={Boolean(detailSno)}
        onOpenChange={(open) => {
          if (!open) setDetailSno(null);
        }}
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
    </PageContainer>
  );
}
