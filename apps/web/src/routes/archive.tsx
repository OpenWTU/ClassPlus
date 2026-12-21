import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  Archive,
  CheckCircle2,
  Clock3,
  ExternalLink,
  FolderArchive,
  FolderOpen,
  Play,
  RefreshCw,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { DataTable, type Column } from '@/components/DataTable';
import { PageHeader } from '@/components/PageHeader';
import {
  Badge,
  Button,
  Dialog,
  Field,
  FilterBar,
  InlineNotice,
  Input,
  MetricStrip,
  PageContainer,
  QuickPills,
  useToast,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime, formatDateTimeFull } from '@/lib/datetime';

interface ArchiveItem {
  activityId: string;
  title: string;
  type: string;
  endAt: string;
  folder: string;
  archived: boolean;
  filePath: string | null;
  fileSize: number;
  archivedAt: string | null;
}

interface ArchiveStatusResponse {
  classCode: string;
  days: number;
  items: ArchiveItem[];
  summary: {
    total: number;
    archived: number;
    pending: number;
  };
}

interface ArchiveRunResponse {
  classCode: string;
  date: string;
  archived: number;
  skipped: number;
  failed: number;
  items: string[];
}

function formatBytes(size: number): string {
  if (!size) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}

function todayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 考勤归档运维页（`/archive`）：
 * 补齐后端已实现但前端缺失的 `GET /archive/status` 与 `POST /archive/run`，
 * 并直连签到活动详情（`/checkin/$activityId`）与班级文件区（`/files`）。
 */
export function ArchivePage() {
  const toast = useToast();
  const qc = useQueryClient();
  const { canOfficer, currentWorkspace } = useAuth();
  const classCode = currentWorkspace?.code ?? '';

  const [days, setDays] = useState<'7' | '14' | '30' | '90'>('14');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'archived'>('all');
  const [runOpen, setRunOpen] = useState(false);
  const [runDate, setRunDate] = useState(todayYmd);
  const [skipExisting, setSkipExisting] = useState(true);
  const [lastResult, setLastResult] = useState<ArchiveRunResponse | null>(null);

  const statusQ = useQuery({
    queryKey: ['archive', 'status', classCode, days],
    queryFn: () => {
      const qs = new URLSearchParams({ days });
      if (classCode) qs.set('classCode', classCode);
      return api.get<ArchiveStatusResponse>(`/archive/status?${qs.toString()}`);
    },
    enabled: canOfficer,
  });

  const runMut = useMutation({
    mutationFn: () =>
      api.post<ArchiveRunResponse>('/archive/run', {
        ...(classCode ? { classCode } : {}),
        date: runDate,
        skipExisting,
      }),
    onSuccess: (res) => {
      setLastResult(res);
      setRunOpen(false);
      toast.success(
        `归档完成：新增 ${res.archived} 份，跳过 ${res.skipped} 份${res.failed > 0 ? `，失败 ${res.failed} 份` : ''}`,
      );
      void qc.invalidateQueries({ queryKey: ['archive', 'status'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const allItems = useMemo(() => statusQ.data?.items ?? [], [statusQ.data?.items]);
  const filteredItems = useMemo(() => {
    if (statusFilter === 'all') return allItems;
    return allItems.filter((item) =>
      statusFilter === 'archived' ? item.archived : !item.archived,
    );
  }, [allItems, statusFilter]);

  const summary = statusQ.data?.summary ?? { total: 0, archived: 0, pending: 0 };

  const columns: Column<ArchiveItem>[] = [
    {
      key: 'title',
      header: '签到活动',
      cell: (row) => (
        <div className="min-w-0">
          <Link
            to="/checkin/$activityId"
            params={{ activityId: row.activityId }}
            className="inline-flex max-w-full items-center gap-1 font-medium text-fg transition-colors hover:text-brand hover:underline"
          >
            <span className="truncate">{row.title}</span>
            <ExternalLink className="size-3 shrink-0 text-fg-subtle" aria-hidden />
          </Link>
          <p className="mt-0.5 text-[11.5px] text-fg-subtle">
            类型：{row.type} · 结束：{formatDateTime(row.endAt)}
          </p>
        </div>
      ),
    },
    {
      key: 'status',
      header: '归档状态',
      width: '120px',
      cell: (row) =>
        row.archived ? (
          <Badge tone="success">
            <CheckCircle2 className="mr-1 size-3" aria-hidden />
            已归档
          </Badge>
        ) : (
          <Badge tone="warning">
            <Clock3 className="mr-1 size-3" aria-hidden />
            待归档
          </Badge>
        ),
    },
    {
      key: 'folder',
      header: '归档目录',
      hideBelow: 'md',
      cell: (row) => (
        <div className="flex items-center gap-2">
          <span className="inline-flex min-w-0 items-center gap-1 text-[12px] text-fg-muted">
            <FolderArchive className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
            <span className="truncate">{row.folder || '—'}</span>
          </span>
          {row.archived ? (
            <Link
              to="/files"
              className="inline-flex shrink-0 items-center gap-0.5 text-[11.5px] font-medium text-brand hover:underline"
            >
              <FolderOpen className="size-3" aria-hidden />
              去文件区
            </Link>
          ) : null}
        </div>
      ),
    },
    {
      key: 'size',
      header: '文件大小',
      align: 'right',
      width: '100px',
      hideBelow: 'sm',
      cell: (row) => (
        <span className="text-[12px] tabular-nums text-fg-muted">{formatBytes(row.fileSize)}</span>
      ),
    },
    {
      key: 'archivedAt',
      header: '归档时间',
      align: 'right',
      width: '150px',
      cell: (row) => (
        <span className="text-[12px] tabular-nums text-fg-subtle">
          {row.archivedAt ? formatDateTimeFull(row.archivedAt) : '—'}
        </span>
      ),
    },
  ];

  if (!canOfficer) {
    return (
      <PageContainer>
        <PageHeader title="考勤归档" description="仅班委及以上权限可查看与触发考勤表归档" />
        <InlineNotice tone="warning" title="权限不足">
          当前角色无法访问考勤归档运维页，如需查阅历史考勤报表请前往「文件」页。
        </InlineNotice>
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title="考勤归档"
        description="核查每日考勤表自动归档状态，支持按日期手动补跑归档任务"
        actions={
          <>
            <Link to="/files">
              <Button size="sm" variant="outline">
                <FolderOpen className="size-3.5" aria-hidden />
                打开文件区
              </Button>
            </Link>
            <Button
              size="sm"
              variant="outline"
              loading={statusQ.isFetching}
              onClick={() => void statusQ.refetch()}
            >
              <RefreshCw className="size-3.5" aria-hidden />
              刷新状态
            </Button>
            <Button size="sm" variant="primary" onClick={() => setRunOpen(true)}>
              <Play className="size-3.5" aria-hidden />
              手动归档
            </Button>
          </>
        }
      />

      <MetricStrip
        columns={3}
        items={[
          {
            key: 'total',
            label: `近 ${days} 天活动`,
            value: summary.total,
            hint: statusQ.data?.classCode || classCode || '当前班级',
            active: statusFilter === 'all',
            onClick: () => setStatusFilter('all'),
          },
          {
            key: 'archived',
            label: '已归档',
            value: summary.archived,
            tone: 'success',
            hint: summary.total > 0 ? `${Math.round((summary.archived / summary.total) * 100)}%` : '0%',
            active: statusFilter === 'archived',
            onClick: () => setStatusFilter('archived'),
          },
          {
            key: 'pending',
            label: '待补归档',
            value: summary.pending,
            tone: summary.pending > 0 ? 'warning' : 'neutral',
            hint: summary.pending > 0 ? '建议手动补跑' : '全部齐全',
            active: statusFilter === 'pending',
            onClick: () => setStatusFilter('pending'),
          },
        ]}
      />

      {lastResult ? (
        <InlineNotice
          tone={lastResult.failed > 0 ? 'warning' : 'success'}
          title={`手动归档执行结果（${lastResult.date}）`}
          action={
            <div className="flex items-center gap-1.5">
              <Link to="/files">
                <Button size="sm" variant="outline">
                  查看归档文件
                </Button>
              </Link>
              <Button size="sm" variant="ghost" onClick={() => setLastResult(null)}>
                关闭
              </Button>
            </div>
          }
        >
          新增归档 {lastResult.archived} 份，跳过已存在 {lastResult.skipped} 份，失败{' '}
          {lastResult.failed} 份。
          {lastResult.items.length > 0 ? ` 生成文件：${lastResult.items.join('、')}` : ''}
        </InlineNotice>
      ) : null}

      <FilterBar
        actions={
          <QuickPills
            aria-label="状态筛选"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: 'all', label: '全部', count: summary.total },
              { value: 'pending', label: '待归档', count: summary.pending },
              { value: 'archived', label: '已归档', count: summary.archived },
            ]}
          />
        }
      >
        <QuickPills
          aria-label="时间范围"
          value={days}
          onChange={setDays}
          options={[
            { value: '7', label: '近 7 天' },
            { value: '14', label: '近 14 天' },
            { value: '30', label: '近 30 天' },
            { value: '90', label: '近 90 天' },
          ]}
        />
      </FilterBar>

      <DataTable
        columns={columns}
        rows={filteredItems}
        rowKey={(r) => r.activityId}
        loading={statusQ.isLoading}
        error={statusQ.isError ? errorMessage(statusQ.error) : null}
        onRetry={() => void statusQ.refetch()}
        emptyTitle="该时间范围内暂无考勤活动"
        emptyDescription="可以切换更长的统计周期，或发起签到活动后再来查看归档结果。"
      />

      <Dialog
        open={runOpen}
        onOpenChange={setRunOpen}
        title="手动触发考勤归档"
        description="将该日期内所有已结束的签到活动导出并归档到班级文件库"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRunOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={runMut.isPending}
              onClick={() => runMut.mutate()}
            >
              <Archive className="size-3.5" aria-hidden />
              立即执行归档
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="目标日期" htmlFor="archive-run-date">
            <Input
              id="archive-run-date"
              type="date"
              value={runDate}
              onChange={(e) => setRunDate(e.target.value)}
            />
          </Field>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-surface-2 p-3 text-[13px]">
            <input
              type="checkbox"
              className="mt-0.5 accent-brand"
              checked={skipExisting}
              onChange={(e) => setSkipExisting(e.target.checked)}
            />
            <span>
              <span className="font-medium text-fg">跳过已归档活动</span>
              <span className="mt-0.5 block text-[12px] text-fg-muted">
                取消勾选将重新生成并覆盖当日已归档的考勤表（适用于补签/改判后的重算）。
              </span>
            </span>
          </label>
        </div>
      </Dialog>
    </PageContainer>
  );
}
