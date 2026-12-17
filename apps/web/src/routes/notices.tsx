import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellRing, ChevronDown, MailOpen, Plus, RefreshCw, Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Pagination } from '@/components/Pagination';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { noticeApi } from '@/features/notice/api';
import { CollapseRow } from '@/features/notice/CollapseRow';
import { useUnreadNoticeCount } from '@/features/notice/hooks';
import { noticeKeys } from '@/features/notice/keys';
import { categoryMeta, NOTICE_CATEGORY_CHIPS } from '@/features/notice/meta';
import { NoticeCard } from '@/features/notice/NoticeCard';
import { NoticeDetailSheet } from '@/features/notice/NoticeDetailSheet';
import { PublishNoticeDialog } from '@/features/notice/PublishNoticeDialog';
import type { NoticeRow } from '@/features/notice/types';

/** 折叠区里已读卡片一次渲染的条数 */
const READ_PAGE = 10;

/**
 * 通知 /notices
 * ---------------------------------------------------------------
 * 一屏一结论：**未读**是一等公民（置顶 + 左竖条 + 摘要），已读整体收进一行折叠。
 * 首屏只有：未读 N（大数字）+ 全部/未读 两个 tab + 两三个文字链，
 * 6 个分类 tab、常驻搜索框、页头「未读 N」徽章全部撤掉；
 * 分类信息由每张卡上的徽章表达，需要筛选时才在「更多分类」里展开（搜标题/正文也在这里）。
 *
 * 班委：页头「发布通知」、详情抽屉里的「已读 N/M + 未读/已读名单」原样保留。
 * 打开详情即写已读回执（`GET /notices/:id`），列表与未读数随之刷新，卡片自己移到「已读」。
 */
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
  /** 已读一次只铺 30 条，避免一次挂几百张卡片；「再看 N 条」一次加 30 */

  const [openId, setOpenId] = useState<string | null>(null);
  const [preview, setPreview] = useState<NoticeRow | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<NoticeRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NoticeRow | null>(null);

  // 搜索框防抖 300ms
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(keyword.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  /**
   * 一次拉满（服务端上限 200 条）而不是 20 条一页：
   * 列表接口没有「未读」筛选参数，未读/已读只能在客户端分区，
   * 分页会让「未读置顶」在翻页时失真。通知量本来就小，一次取完最诚实。
   */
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
  /** 未读在前（filter 保持服务端顺序：置顶 → 发布时间倒序），已读在后 */
  const unreadItems = useMemo(() => (items ?? []).filter((notice) => !notice.isRead), [items]);
  const readItems = useMemo(() => (items ?? []).filter((notice) => notice.isRead), [items]);

  /** 已读列表分页：每页 10 条（原来「再看 30 条」会越点越长） */
  const [readPage, setReadPage] = useState(1);
  const readTotalPages = Math.max(1, Math.ceil(readItems.length / READ_PAGE));
  const readSafePage = Math.min(readPage, readTotalPages);
  const pagedReadItems = readItems.slice((readSafePage - 1) * READ_PAGE, readSafePage * READ_PAGE);

  // 换班级或换筛选条件后回到第一页，避免沿用上一份列表的页码跳过开头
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

  /** 详情抽屉 → 编辑：先关抽屉（两层浮层同为 z-[80]，同开必然打架） */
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
    <div className="space-y-4">
      {/* 构件 2 · PageStrip：左标题 + 右未读数（点击滚动到未读区） */}
      <div className="flex min-h-10 items-end justify-between gap-2 border-b border-border pb-2">
        <h1 className="text-[15px] font-semibold text-fg">通知</h1>
        <div className="flex items-center gap-3">
          <span className="text-[11px] text-fg-subtle">
            {!listQuery.data || (items?.length ?? 0) === 0
              ? ''
              : unreadCount > 0
                ? `未读 ${unreadCount} 条`
                : '全部已读'}
          </span>
          {canPublish ? (
            <Button
              variant="outline"
              leftIcon={<BellRing className="size-4" />}
              className="h-9"
              onClick={openCreate}
            >
              发布
            </Button>
          ) : null}
        </div>
      </div>

      {/* 两个 tab + 一个「更多分类」出口；这一行以下才是内容 */}
      <div className="flex items-center gap-2">
        <Tabs
          variant="pill"
          items={[
            { value: 'all', label: '全部' },
            {
              value: 'unread',
              label: '未读',
              badge:
                unreadCount > 0 ? (
                  <span className="rounded-full bg-brand-soft px-1.5 text-[10px] font-semibold tabular-nums text-brand">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                ) : null,
            },
          ]}
          value={tab}
          onChange={(value) => setTab(value === 'unread' ? 'unread' : 'all')}
          className="[&>button]:min-h-11 [&>button]:px-4"
        />
        <Button
          variant={activeCategory ? 'soft' : 'ghost'}
          size="sm"
          className="ml-auto h-11 shrink-0"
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
          {activeCategory ?? '更多分类'}
        </Button>
      </div>

      {panelOpen ? (
        <Card padding="sm" className="animate-fade-in space-y-2.5">
          <Input
            value={keyword}
            placeholder="搜索标题或正文…"
            leftSlot={<Search className="size-3.5" />}
            onChange={(event) => setKeyword(event.target.value)}
            aria-label="搜索通知"
            className="h-11"
          />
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
              className="min-h-11 text-[12px] text-brand underline-offset-4 hover:underline"
            >
              清空筛选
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
            className="h-11"
            leftIcon={<RefreshCw className="size-3.5" />}
            onClick={() => void listQuery.refetch()}
          >
            重试
          </Button>
        </Card>
      ) : listQuery.isLoading ? (
        <div className="space-y-2">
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
                <Button variant="outline" size="sm" className="h-11" onClick={clearFilters}>
                  清空筛选
                </Button>
              ) : canPublish ? (
                <Button
                  size="sm"
                  className="h-11"
                  leftIcon={<Plus className="size-4" />}
                  onClick={openCreate}
                >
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
                <Button
                  variant="outline"
                  size="sm"
                  className="h-11"
                  onClick={() => setTab('all')}
                >
                  看全部通知
                </Button>
              }
            />
          </Card>
        ) : (
          <section className="space-y-2">
            <SectionLabel>未读 · {unreadItems.length}</SectionLabel>
            {renderCards(unreadItems, 'unread')}
          </section>
        )
      ) : (
        <>
          {unreadItems.length > 0 ? (
            <section className="space-y-2">
              <SectionLabel>未读 · {unreadItems.length}</SectionLabel>
              {renderCards(unreadItems, 'unread')}
            </section>
          ) : (
            <p className="px-0.5 text-[12px] text-fg-subtle">没有未读通知。</p>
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
                {/*
                  原来是「再看 30 条」累加——列表只会越来越长，翻不到头。
                  改成每页 10 条的翻页，和请假/成员/审计一致。
                */}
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
        <p className="px-0.5 text-[11px] text-fg-subtle">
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
              className="h-11"
              disabled={removeMutation.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              className="h-11"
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
    </div>
  );
}

/** 分区标题：未读 / 已读，12px 灰字 + 条数，不抢标题 */
function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <h2 className="flex items-center gap-1.5 px-0.5 text-[12px] font-medium tabular-nums text-fg-muted">
      <span className="size-1.5 rounded-full bg-brand" aria-hidden />
      {children}
    </h2>
  );
}

/** 分类 chip：「更多分类」面板里的可点选项 */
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
        'min-h-11 rounded-full border px-3 text-[12px] font-medium transition-colors',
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
