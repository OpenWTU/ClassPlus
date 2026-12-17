import { useQuery } from '@tanstack/react-query';
import { Ban, FileSearch, Lock, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DataTable, type Column } from '@/components/DataTable';
import { PageHeader } from '@/components/PageHeader';
import { Pagination } from '@/components/Pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { queryKeys } from '@/lib/query';

/* -------------------------------------------------------------------------- */
/* 契约：GET /api/identity/audit?action=&actorSno=&targetType=&page=&size=       */
/*      权限 class_admin（班长/平台）                                          */
/*      → Paged<{ id, actorSno, action, targetType, targetId,                  */
/*                before, after, ip, createdAt }>                              */
/*                                                                            */
/* 后端细节（identity.service.listAudit）：                                     */
/*  - `targetType` 缺省时**强制按 `person` 过滤**，所以下拉里「全部」等价人员审计 */
/*  - `action` 是 contains 匹配，填 `checkin` 就能捞出全部签到相关动作           */
/* -------------------------------------------------------------------------- */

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

interface AuditPage {
  items: AuditRow[];
  total: number;
  page: number;
  size: number;
}

/** 常用动作（后端现有写入点），与接口返回的 distinct 合并成下拉选项 */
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

/** targetType 选项；`''` = 不传，后端按人员过滤 */
const TARGET_TYPES = [
  { value: '', label: '全部（后端按人员）' },
  { value: 'person', label: '人员' },
  { value: 'checkin_record', label: '签到记录' },
  { value: 'notice', label: '通知' },
  { value: 'todo', label: '待办' },
  { value: 'timetable', label: '课表' },
  { value: 'account', label: '账号' },
] as const;

const ACTION_TONE: Record<string, 'brand' | 'accent' | 'success' | 'warning' | 'danger' | 'neutral'> = {
  create: 'success',
  update: 'brand',
  delete: 'danger',
  review: 'accent',
  mark: 'warning',
};

function actionTone(action: string): 'brand' | 'accent' | 'success' | 'warning' | 'danger' | 'neutral' {
  const tail = action.split('.').pop() ?? '';
  for (const key of Object.keys(ACTION_TONE)) {
    if (tail.includes(key)) return ACTION_TONE[key];
  }
  return 'neutral';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `12-01 19:23:07` */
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

/** 详情：`<details>` 原生折叠，键盘可达、无 alert/confirm */
function DetailCell({ row }: { row: AuditRow }) {
  const payload = useMemo(
    () => ({ before: row.before ?? null, after: row.after ?? null, ip: row.ip ?? null }),
    [row.before, row.after, row.ip],
  );
  const text = useMemo(() => {
    try {
      return JSON.stringify(payload, null, 2);
    } catch {
      return String(payload);
    }
  }, [payload]);

  if (!hasDetail(row)) return <span className="text-[12px] text-fg-subtle">—</span>;

  return (
    <details className="group">
      <summary
        className={cn(
          'flex min-h-11 cursor-pointer list-none items-center gap-1 text-[12px] font-medium text-brand',
          'hover:underline [&::-webkit-details-marker]:hidden',
        )}
      >
        <span className="group-open:hidden">展开</span>
        <span className="hidden group-open:inline">收起</span>
      </summary>
      <pre
        className="mt-1 max-h-56 max-w-[70vw] overflow-auto rounded-[8px] border border-border bg-surface-2 p-2 font-mono text-[11px] leading-relaxed text-fg-muted sm:max-w-[42ch]"
        style={{ scrollbarWidth: 'thin' }}
      >
        {text}
      </pre>
    </details>
  );
}

/**
 * 审计查询 `/audit`
 * ---------------------------------------------------------------
 * 班长/平台用的「谁在什么时候改了什么」流水。三个筛选（动作 / 操作人 / 目标类型）+ 分页。
 * 详情走原生 `<details>` 折叠 JSON，避免把一整段 before/after 铺在表格里。
 * 无权限（403）给空态，不弹任何对话框。
 */
export function AuditPage() {
  const { platform, canManage } = useAuth();

  // 后端 @RequireRole('class_admin')：班长 / 平台管理员
  const allowed = platform || canManage;

  const [action, setAction] = useState('');
  const [targetType, setTargetType] = useState('');
  const [actorInput, setActorInput] = useState('');
  const [actorSno, setActorSno] = useState('');
  const [page, setPage] = useState(1);

  // 操作人输入防抖 300ms（学号输一半不该打接口）
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setActorSno(actorInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [actorInput]);

  const filters = { action, actorSno, targetType, page };

  const auditQuery = useQuery({
    queryKey: queryKeys.auditLogs(filters),
    queryFn: () =>
      api.get<AuditPage>('/identity/audit', {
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

  /** `?? []` 每次渲染都会造新数组；包一层 useMemo，下游 useMemo 才会真正生效 */
  const items = useMemo(() => auditQuery.data?.items ?? [], [auditQuery.data]);
  const total = auditQuery.data?.total ?? 0;

  // 下拉选项 = 常用动作 ∪ 当前结果里出现过的动作（后端新增动作会自动出现）
  const actionOptions = useMemo(() => {
    const seen = new Set<string>(COMMON_ACTIONS);
    for (const row of items) if (row.action) seen.add(row.action);
    const list = [...seen].sort((a, b) => a.localeCompare(b));
    return [{ value: '', label: '全部动作' }, ...list.map((value) => ({ value, label: value }))];
  }, [items]);

  const filtered = Boolean(action || actorSno || targetType);
  const forbidden = !allowed || (auditQuery.error instanceof ApiError && auditQuery.error.status === 403);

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
          <span className="truncate font-mono text-[12px] text-fg-muted">{row.targetId ?? '—'}</span>
        </span>
      ),
    },
    {
      key: 'detail',
      header: '详情',
      cell: (row) => <DetailCell row={row} />,
    },
  ];

  const header = (
    <PageHeader
      title="审计查询"
      description="谁在什么时候改了什么：人员、签到审批、通知、待办、课表的管理动作都会留痕。"
      actions={
        <Button
          variant="outline"
          size="md"
          leftIcon={<RefreshCw className={cn('size-4', auditQuery.isFetching && 'animate-cp-spin')} />}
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
      <div className="space-y-4">
        {header}
        <Card>
          <EmptyState
            icon={<Lock className="size-5" />}
            title="仅班长可查审计"
            description="审计流水涉及全班成员的操作记录，接口只对班长与平台管理员开放。班委可在签到页查看本班的考勤明细。"
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {header}

      {/* ---- 筛选区 ---- */}
      <Card padding="sm">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="w-full sm:w-56">
            <Select
              aria-label="按动作筛选"
              value={action}
              options={actionOptions}
              onChange={(event) => {
                setAction(event.target.value);
                setPage(1);
              }}
              className="min-h-11 sm:min-h-9"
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
              className="min-h-11 sm:min-h-9"
            />
          </div>
          <div className="w-full sm:w-48">
            <Input
              value={actorInput}
              placeholder="操作人学号"
              aria-label="按操作人学号筛选"
              leftSlot={<Search className="size-3.5" />}
              onChange={(event) => setActorInput(event.target.value)}
              className="min-h-11 sm:min-h-9"
              inputMode="numeric"
            />
          </div>
          <div className="flex items-center gap-2 sm:ml-auto">
            {filtered ? (
              <Button
                variant="ghost"
                size="md"
                leftIcon={<RotateCcw className="size-4" />}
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
            <span className="text-[12px] text-fg-subtle">共 {total} 条</span>
          </div>
        </div>
        {!targetType ? (
          <p className="mt-2 text-[11px] text-fg-subtle">
            目标类型选「全部」时，后端仍按人员（person）返回；要看签到/通知/待办的记录请显式选择。动作是包含匹配，填
            <span className="mx-0.5 font-mono">checkin</span>
            可一次捞出签到相关动作。
          </p>
        ) : null}
      </Card>

      {/* ---- 表格 ---- */}
      <DataTable
        columns={columns}
        rows={items}
        rowKey={(row) => row.id}
        loading={auditQuery.isLoading}
        error={auditQuery.isError ? errorMessage(auditQuery.error) : null}
        onRetry={() => void auditQuery.refetch()}
        emptyTitle="没有匹配的审计记录"
        emptyDescription={
          filtered ? '换个动作或学号再试试，也可以点「清除筛选」看全部。' : '有管理动作发生后，这里会出现流水。'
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
        footer={
          <Pagination page={page} size={PAGE_SIZE} total={total} onChange={setPage} />
        }
        skeletonRows={6}
      />

      {auditQuery.isError && auditQuery.error instanceof ApiError && auditQuery.error.status === 403 ? (
        <p className="flex items-center gap-1.5 text-[12px] text-danger">
          <Ban className="size-3.5" aria-hidden />
          当前身份没有查询审计的权限
        </p>
      ) : null}
    </div>
  );
}
