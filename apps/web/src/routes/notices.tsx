import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  BellRing,
  ChevronDown,
  MailOpen,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Pagination } from '@/components/Pagination';
import {
  Button,
  Card,
  Dialog,
  EmptyState,
  FilterBar,
  Input,
  PageContainer,
  QuickPills,
  Skeleton,
  useToast,
} from '@/components/ui';
import { noticeApi } from '@/features/notice/api';
import { CollapseRow } from '@/features/notice/CollapseRow';
import { useUnreadNoticeCount } from '@/features/notice/hooks';
import { noticeKeys } from '@/features/notice/keys';
import { categoryMeta, NOTICE_CATEGORY_CHIPS } from '@/features/notice/meta';
import { NoticeCard } from '@/features/notice/NoticeCard';
import { NoticeDetailSheet } from '@/features/notice/NoticeDetailSheet';
import { PublishNoticeDialog } from '@/features/notice/PublishNoticeDialog';
import type { NoticeRow } from '@/features/notice/types';
import { errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { cn } from '@/lib/cn';

const READ_PAGE = 10;

/** 通知 `/notices`（全端响应式重构版） */
export function NoticesPage() {
  const classCode = useClassCode();
  const { canManage, hasRole, user } = useAuth();
  const canPublish = canManage || hasRole(['class_officer', 'class_admin']);
  const toast = useToast();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [category, setCategory] = useState<string>('all');
  const [panelOpen, setPanelOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [query, setQuery] = useState('');
  const [readOpen, setReadOpen] = useState(false);

  const [openId, setOpenId] = useState<string | null>(null);
  const [preview, setPreview] = useState<NoticeRow | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<NoticeRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NoticeRow | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(keyword.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  const listQuery = useQuery({
    queryKey: noticeKeys.list(classCode, category, query, 1),
    queryFn: () =>
      noticeApi.list({
        classCode: classCode ?? undefined,
        category: category === 'all' ? undefined : category,
        q: query || undefined,
        page: 1,
        size: 200,
      }),
    enabled: Boolean(classCode),
  });

  const unread = useUnreadNoticeCount();
  const unreadCount = unread.data ?? 0;

  const items = listQuery.data?.items;
  const unreadItems = useMemo(() => (items ?? []).filter((notice) => !notice.isRead), [items]);
  const readItems = useMemo(() => (items ?? []).filter((notice) => notice.isRead), [items]);

  const [readPage, setReadPage] = useState(1);
  const readTotalPages = Math.max(1, Math.ceil(readItems.length / READ_PAGE));
  const readSafePage = Math.min(readPage, readTotalPages);
  const pagedReadItems = readItems.slice((readSafePage - 1) * READ_PAGE, readSafePage * READ_PAGE);

  useEffect(() => {
    setReadPage(1);
  }, [classCode, category, query, tab]);

  const activeCategory = category === 'all' ? null : categoryMeta(category).label;
  const hasFilter = Boolean(query) || category !== 'all';

  const open = (notice: NoticeRow) => {
    setPreview(notice);
    setOpenId(notice.id);
  };

  const openCreate = () => {
    setEditTarget(null);
    setFormOpen(true);
  };

  const openEdit = (notice: NoticeRow) => {
    setEditTarget(notice);
    setFormOpen(true);
    setOpenId(null);
    setPreview(null);
  };

  const removeMutation = useMutation({
    mutationFn: (notice: NoticeRow) => noticeApi.remove(notice.id),
    onSuccess: (_data, notice) => {
      void queryClient.invalidateQueries({ queryKey: noticeKeys.listPrefix });
      void queryClient.invalidateQueries({ queryKey: noticeKeys.unread(classCode) });
      void queryClient.invalidateQueries({ queryKey: noticeKeys.detail(notice.id) });
      toast.success('通知已删除', `「${notice.title}」不会再出现在班级列表里`);
      setDeleteTarget(null);
      setOpenId(null);
      setPreview(null);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const clearFilters = () => {
    setKeyword('');
    setQuery('');
    setCategory('all');
  };

  const renderCards = (rows: NoticeRow[], emphasis: 'unread' | 'read') =>
    rows.map((notice) => (
      <NoticeCard
        key={notice.id}
        notice={notice}
        onOpen={open}
        emphasis={emphasis}
        showReadStat={canPublish}
      />
    ));

  return (
    <PageContainer maxWidth="narrow">
      <PageHeader
        title="通知"
        description={
          !listQuery.data || (items?.length ?? 0) === 0
            ? '班级公告与已读回执'
            : unreadCount > 0
              ? `当前有 ${unreadCount} 条未读通知，点开即可自动回执已读`
              : '所有通知均已阅读'
        }
        actions={
          canPublish ? (
            <Button
              size="sm"
              leftIcon={<BellRing className="size-3.5" />}
              onClick={openCreate}
            >
              发布通知
            </Button>
          ) : undefined
        }
      />

      <FilterBar
        actions={
          <Button
            variant={activeCategory ? 'soft' : 'ghost'}
            size="sm"
            rightIcon={
              <ChevronDown
                className={cn('size-3.5 transition-transform', panelOpen && 'rotate-180')}
                aria-hidden
              />
            }
            aria-expanded={panelOpen}
            onClick={() => setPanelOpen((prev) => !prev)}
          >
            <SlidersHorizontal className="size-3.5" aria-hidden />
            {activeCategory ?? '分类筛选'}
          </Button>
        }
      >
        <QuickPills
          aria-label="通知阅读状态筛选"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'all', label: '全部通知', count: items?.length ?? 0 },
            { value: 'unread', label: '未读', count: unreadCount },
          ]}
        />
        <div className="min-w-[11rem] flex-1 sm:max-w-[14rem]">
          <Input
            value={keyword}
            placeholder="搜索标题或正文…"
            leftSlot={<Search className="size-3.5" />}
            onChange={(event) => setKeyword(event.target.value)}
            aria-label="搜索通知"
          />
        </div>
      </FilterBar>

      {panelOpen ? (
        <Card padding="sm" className="animate-fade-in space-y-2.5">
          <div className="flex flex-wrap gap-1.5">
            <FilterChip active={category === 'all'} onClick={() => setCategory('all')}>
              全部类别
            </FilterChip>
            {NOTICE_CATEGORY_CHIPS.map((chip) => (
              <FilterChip
                key={chip.value}
                active={category === chip.value}
                onClick={() => setCategory(category === chip.value ? 'all' : chip.value)}
              >
                {chip.label}
              </FilterChip>
            ))}
          </div>
          {hasFilter ? (
            <button
              type="button"
              onClick={clearFilters}
              className="text-[12px] font-medium text-brand underline-offset-4 hover:underline"
            >
              清空全部筛选
            </button>
          ) : null}
        </Card>
      ) : null}

      {!classCode ? (
        <Card>
          <EmptyState
            icon={<Bell className="size-5" />}
            title="还没有选择班级"
            description="在右上角切换到一个班级工作区后，就能看到该班的通知了。"
          />
        </Card>
      ) : listQuery.isError ? (
        <Card className="flex flex-col items-center gap-2 py-10 text-center">
          <p className="text-[13px] font-medium text-fg">通知加载失败</p>
          <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(listQuery.error)}</p>
          <Button
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="size-3.5" />}
            onClick={() => void listQuery.refetch()}
          >
            重试
          </Button>
        </Card>
      ) : listQuery.isLoading ? (
        <div className="space-y-2.5">
          {Array.from({ length: 3 }).map((_, index) => (
            <Card key={index} padding="sm" className="space-y-2">
              <Skeleton className="h-4 w-3/5" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-2/5" />
            </Card>
          ))}
        </div>
      ) : (items?.length ?? 0) === 0 ? (
        <Card>
          <EmptyState
            icon={<Bell className="size-5" />}
            title={hasFilter ? '没有匹配的通知' : '还没有通知'}
            description={
              hasFilter
                ? '换个关键词或类别试试。'
                : canPublish
                  ? '发布第一条通知，把班务安排同步给全班。'
                  : '班委发布通知后会出现在这里。'
            }
            action={
              hasFilter ? (
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  清空筛选
                </Button>
              ) : canPublish ? (
                <Button size="sm" leftIcon={<Plus className="size-4" />} onClick={openCreate}>
                  发布通知
                </Button>
              ) : null
            }
          />
        </Card>
      ) : tab === 'unread' ? (
        unreadItems.length === 0 ? (
          <Card>
            <EmptyState
              icon={<MailOpen className="size-5" />}
              title="没有未读通知"
              description="都读过了，有新的会出现在这里。"
              action={
                <Button variant="outline" size="sm" onClick={() => setTab('all')}>
                  看全部通知
                </Button>
              }
            />
          </Card>
        ) : (
          <section className="space-y-2.5">
            <SectionLabel>未读 · {unreadItems.length}</SectionLabel>
            {renderCards(unreadItems, 'unread')}
          </section>
        )
      ) : (
        <>
          {unreadItems.length > 0 ? (
            <section className="space-y-2.5">
              <SectionLabel>未读 · {unreadItems.length}</SectionLabel>
              {renderCards(unreadItems, 'unread')}
            </section>
          ) : (
            <p className="px-0.5 text-[12px] text-fg-subtle">当前没有未读通知。</p>
          )}

          {readItems.length > 0 ? (
            <CollapseRow
              label="已读"
              count={readItems.length}
              icon={<MailOpen className="size-3.5" aria-hidden />}
              open={readOpen}
              onToggle={() => setReadOpen((prev) => !prev)}
            >
              <div className="space-y-2">
                {renderCards(pagedReadItems, 'read')}
                {readItems.length > READ_PAGE ? (
                  <Pagination
                    page={readSafePage}
                    size={READ_PAGE}
                    total={readItems.length}
                    onChange={setReadPage}
                  />
                ) : null}
              </div>
            </CollapseRow>
          ) : null}
        </>
      )}

      {listQuery.data && listQuery.data.total > (items?.length ?? 0) ? (
        <p className="px-0.5 text-[11.5px] text-fg-subtle">
          共 {listQuery.data.total} 条，这里显示最近 {items?.length ?? 0} 条。
        </p>
      ) : null}

      <NoticeDetailSheet
        noticeId={openId}
        preview={preview}
        canManage={canPublish}
        viewerSno={user?.sno}
        onEdit={openEdit}
        onDelete={(notice) => {
          setOpenId(null);
          setPreview(null);
          setDeleteTarget(notice);
        }}
        onOpenChange={(next) => {
          if (!next) {
            setOpenId(null);
            setPreview(null);
          }
        }}
      />

      <PublishNoticeDialog
        open={formOpen}
        onOpenChange={(next) => {
          setFormOpen(next);
          if (!next) setEditTarget(null);
        }}
        classCode={classCode}
        notice={editTarget}
        onPublished={() => {
          if (!editTarget) {
            clearFilters();
            setTab('all');
          }
        }}
      />

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null);
        }}
        title="删除通知"
        description={deleteTarget?.title}
        size="sm"
        dismissible={!removeMutation.isPending}
        footer={
          <>
            <Button
              variant="outline"
              disabled={removeMutation.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              loading={removeMutation.isPending}
              leftIcon={<Trash2 className="size-4" />}
              onClick={() => deleteTarget && removeMutation.mutate(deleteTarget)}
            >
              删除
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-muted">
          删除后这条通知会从全班列表里消失，已读回执也一起失效（数据库里只做软删，不物理清理）。
          {deleteTarget?.pinned ? ' 这是一条置顶通知，删掉后列表会重新排序。' : ''}
        </p>
      </Dialog>
    </PageContainer>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <h2 className="flex items-center gap-1.5 px-0.5 text-[12px] font-medium tabular-nums text-fg-muted">
      <span className="size-1.5 rounded-full bg-brand" aria-hidden />
      {children}
    </h2>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'min-h-9 rounded-full border px-3 text-[12px] font-medium transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/45',
        active
          ? 'border-brand/40 bg-brand-soft text-brand'
          : 'border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg',
      )}
    >
      {children}
    </button>
  );
}
