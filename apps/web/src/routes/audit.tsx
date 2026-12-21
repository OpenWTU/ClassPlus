import { useQuery } from '@tanstack/react-query';
import { Ban, Check, Copy, Eye, FileSearch, Lock, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DataTable, type Column } from '@/components/DataTable';
import { PageHeader } from '@/components/PageHeader';
import { Pagination } from '@/components/Pagination';
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  FilterBar,
  InlineNotice,
  Input,
  PageContainer,
  Select,
  useToast,
} from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { queryKeys } from '@/lib/query';

const PAGE_SIZE = 10;

interface AuditRow {
  id: string;
  actorSno: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  createdAt: string;
}

interface AuditPageData {
  items: AuditRow[];
  total: number;
  page: number;
  size: number;
}

const COMMON_ACTIONS = [
  'person.create',
  'person.update',
  'person.role_update',
  'person.duty_update',
  'checkin.review',
  'checkin.manual_mark',
  'notice.create',
  'notice.update',
  'notice.delete',
  'todo.create',
  'todo.done',
  'timetable.periods_put',
] as const;

const TARGET_TYPES = [
  { value: '', label: '全部（默认人员）' },
  { value: 'person', label: '人员' },
  { value: 'checkin_record', label: '签到记录' },
  { value: 'notice', label: '通知' },
  { value: 'todo', label: '待办' },
  { value: 'timetable', label: '课表' },
  { value: 'account', label: '账号' },
] as const;

const ACTION_TONE: Record<
  string,
  'brand' | 'accent' | 'success' | 'warning' | 'danger' | 'neutral'
> = {
  create: 'success',
  update: 'brand',
  delete: 'danger',
  review: 'accent',
  mark: 'warning',
};

function actionTone(
  action: string,
): 'brand' | 'accent' | 'success' | 'warning' | 'danger' | 'neutral' {
  const tail = action.split('.').pop() ?? '';
  for (const key of Object.keys(ACTION_TONE)) {
    if (tail.includes(key)) return ACTION_TONE[key];
  }
  return 'neutral';
}

const pad = (n: number) => String(n).padStart(2, '0');

function fmtTimestamp(value: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function hasDetail(row: AuditRow): boolean {
  return row.before !== null && row.before !== undefined
    ? true
    : row.after !== null && row.after !== undefined
      ? true
      : Boolean(row.ip);
}

function formatJson(value: unknown): string {
  if (value === null || value === undefined) return '无';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** 审计查询 `/audit`（全端响应式重构版，变更详情走独立三级弹窗） */
export function AuditPage() {
  const toast = useToast();
  const { platform, canManage } = useAuth();
  const allowed = platform || canManage;

  const [action, setAction] = useState('');
  const [targetType, setTargetType] = useState('');
  const [actorInput, setActorInput] = useState('');
  const [actorSno, setActorSno] = useState('');
  const [page, setPage] = useState(1);
  const [detailRow, setDetailRow] = useState<AuditRow | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setActorSno(actorInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [actorInput]);

  useEffect(() => {
    setCopied(false);
  }, [detailRow?.id]);

  const filters = { action, actorSno, targetType, page };

  const auditQuery = useQuery({
    queryKey: queryKeys.auditLogs(filters),
    queryFn: () =>
      api.get<AuditPageData>('/identity/audit', {
        query: {
          action: action || undefined,
          actorSno: actorSno || undefined,
          targetType: targetType || undefined,
          page,
          size: PAGE_SIZE,
        },
      }),
    enabled: allowed,
    retry: (failureCount, error) => {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
      return failureCount < 1;
    },
  });

  const items = useMemo(() => auditQuery.data?.items ?? [], [auditQuery.data]);
  const total = auditQuery.data?.total ?? 0;

  const actionOptions = useMemo(() => {
    const seen = new Set<string>(COMMON_ACTIONS);
    for (const row of items) if (row.action) seen.add(row.action);
    const list = [...seen].sort((a, b) => a.localeCompare(b));
    return [{ value: '', label: '全部动作' }, ...list.map((value) => ({ value, label: value }))];
  }, [items]);

  const filtered = Boolean(action || actorSno || targetType);
  const forbidden =
    !allowed || (auditQuery.error instanceof ApiError && auditQuery.error.status === 403);

  const copyDetailJson = async () => {
    if (!detailRow) return;
    const payload = {
      id: detailRow.id,
      createdAt: detailRow.createdAt,
      actorSno: detailRow.actorSno,
      action: detailRow.action,
      targetType: detailRow.targetType,
      targetId: detailRow.targetId,
      ip: detailRow.ip,
      before: detailRow.before ?? null,
      after: detailRow.after ?? null,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopied(true);
      toast.success('已复制审计详情 JSON');
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  };

  const columns: Column<AuditRow>[] = [
    {
      key: 'createdAt',
      header: '时间',
      width: '132px',
      cell: (row) => (
        <span className="whitespace-nowrap font-mono text-[12px] tabular-nums text-fg-muted">
          {fmtTimestamp(row.createdAt)}
        </span>
      ),
    },
    {
      key: 'actorSno',
      header: '操作人',
      width: '120px',
      hideBelow: 'sm',
      cell: (row) =>
        row.actorSno ? (
          <span className="font-mono text-[12px] text-fg">{row.actorSno}</span>
        ) : (
          <span className="text-[12px] text-fg-subtle">系统</span>
        ),
    },
    {
      key: 'action',
      header: '动作',
      width: '168px',
      cell: (row) => (
        <Badge tone={actionTone(row.action)} className="font-mono">
          {row.action}
        </Badge>
      ),
    },
    {
      key: 'target',
      header: '目标',
      hideBelow: 'md',
      cell: (row) => (
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge tone="outline">{row.targetType}</Badge>
          <span className="truncate font-mono text-[12px] text-fg-muted">
            {row.targetId ?? '—'}
          </span>
        </span>
      ),
    },
    {
      key: 'detail',
      header: '详情',
      align: 'right',
      width: '104px',
      cell: (row) =>
        hasDetail(row) ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-9 sm:h-8"
            leftIcon={<Eye className="size-3.5" />}
            onClick={() => setDetailRow(row)}
          >
            查看变更
          </Button>
        ) : (
          <span className="text-[12px] text-fg-subtle">—</span>
        ),
    },
  ];

  const header = (
    <PageHeader
      title="审计日志"
      description="追踪人员、签到审批、通知、待办与课表的所有关键变更记录"
      actions={
        <Button
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className={cn('size-3.5', auditQuery.isFetching && 'animate-cp-spin')} />}
          onClick={() => void auditQuery.refetch()}
          disabled={!allowed}
        >
          刷新
        </Button>
      }
    />
  );

  if (forbidden) {
    return (
      <PageContainer>
        {header}
        <Card>
          <EmptyState
            icon={<Lock className="size-5" />}
            title="仅班长可查审计"
            description="审计流水涉及全班成员的操作记录，接口只对班长与平台管理员开放。班委可在签到页查看本班的考勤明细。"
          />
        </Card>
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      {header}

      <FilterBar
        actions={
          <div className="flex items-center gap-2">
            {filtered ? (
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<RotateCcw className="size-3.5" />}
                onClick={() => {
                  setAction('');
                  setTargetType('');
                  setActorInput('');
                  setActorSno('');
                  setPage(1);
                }}
              >
                清除筛选
              </Button>
            ) : null}
            <Badge tone="neutral">共 {total} 条</Badge>
          </div>
        }
      >
        <div className="w-full sm:w-52">
          <Select
            aria-label="按动作筛选"
            value={action}
            options={actionOptions}
            onChange={(event) => {
              setAction(event.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="w-full sm:w-44">
          <Select
            aria-label="按目标类型筛选"
            value={targetType}
            options={[...TARGET_TYPES]}
            onChange={(event) => {
              setTargetType(event.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="w-full sm:w-48">
          <Input
            value={actorInput}
            placeholder="操作人学号"
            aria-label="按操作人学号筛选"
            leftSlot={<Search className="size-3.5" />}
            onChange={(event) => setActorInput(event.target.value)}
            inputMode="numeric"
          />
        </div>
      </FilterBar>

      {!targetType ? (
        <InlineNotice tone="info">
          目标类型选「全部」时，后端默认按人员（person）返回；如需查看签到、通知或待办的审计流水，请在上方下拉中显式选择对应类型。
        </InlineNotice>
      ) : null}

      <DataTable
        columns={columns}
        rows={items}
        rowKey={(row) => row.id}
        loading={auditQuery.isLoading}
        error={auditQuery.isError ? errorMessage(auditQuery.error) : null}
        onRetry={() => void auditQuery.refetch()}
        emptyTitle="没有匹配的审计记录"
        emptyDescription={
          filtered
            ? '换个动作或学号再试试，也可以点「清除筛选」看全部。'
            : '有管理动作发生后，这里会出现流水。'
        }
        empty={
          filtered ? undefined : (
            <EmptyState
              icon={<FileSearch className="size-5" />}
              title="暂无审计记录"
              description="人员、签到、通知、待办、课表的增删改都会写入审计；现在的过滤条件没有命中任何流水。"
            />
          )
        }
        footer={<Pagination page={page} size={PAGE_SIZE} total={total} onChange={setPage} />}
        skeletonRows={6}
      />

      {auditQuery.isError && auditQuery.error instanceof ApiError && auditQuery.error.status === 403 ? (
        <p className="flex items-center gap-1.5 text-[12px] text-danger">
          <Ban className="size-3.5" aria-hidden />
          当前身份没有查询审计的权限
        </p>
      ) : null}

      <Dialog
        open={Boolean(detailRow)}
        onOpenChange={(open) => {
          if (!open) setDetailRow(null);
        }}
        title="审计变更详情"
        description={detailRow ? `${detailRow.action} · ${fmtTimestamp(detailRow.createdAt)}` : undefined}
        size="xl"
        footer={
          <>
            <Button
              variant="outline"
              leftIcon={copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
              onClick={() => void copyDetailJson()}
            >
              {copied ? '已复制' : '复制 JSON'}
            </Button>
            <Button onClick={() => setDetailRow(null)}>关闭</Button>
          </>
        }
      >
        {detailRow ? (
          <div className="space-y-4">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-[8px] border border-border bg-surface-2 px-2.5 py-1.5">
                <p className="text-[11px] text-fg-subtle">操作人</p>
                <p className="font-mono text-[12px] text-fg">{detailRow.actorSno ?? '系统'}</p>
              </div>
              <div className="rounded-[8px] border border-border bg-surface-2 px-2.5 py-1.5">
                <p className="text-[11px] text-fg-subtle">动作</p>
                <p className="truncate font-mono text-[12px] text-fg">{detailRow.action}</p>
              </div>
              <div className="rounded-[8px] border border-border bg-surface-2 px-2.5 py-1.5">
                <p className="text-[11px] text-fg-subtle">目标对象</p>
                <p className="truncate font-mono text-[12px] text-fg">
                  {detailRow.targetType}
                  {detailRow.targetId ? ` · ${detailRow.targetId}` : ''}
                </p>
              </div>
              <div className="rounded-[8px] border border-border bg-surface-2 px-2.5 py-1.5">
                <p className="text-[11px] text-fg-subtle">来源 IP</p>
                <p className="font-mono text-[12px] text-fg">{detailRow.ip ?? '—'}</p>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <p className="text-[12px] font-medium text-fg-muted">变更前（Before）</p>
                <pre className="max-h-72 overflow-auto rounded-[10px] border border-border bg-surface-2 p-3 font-mono text-[11.5px] leading-relaxed text-fg-muted">
                  {formatJson(detailRow.before)}
                </pre>
              </div>
              <div className="min-w-0 space-y-1.5">
                <p className="text-[12px] font-medium text-fg-muted">变更后（After）</p>
                <pre className="max-h-72 overflow-auto rounded-[10px] border border-border bg-surface-2 p-3 font-mono text-[11.5px] leading-relaxed text-fg">
                  {formatJson(detailRow.after)}
                </pre>
              </div>
            </div>
          </div>
        ) : null}
      </Dialog>
    </PageContainer>
  );
}
