import { Pencil, PhoneCall } from 'lucide-react';
import { DataTable, type Column } from '@/components/DataTable';
import { Pagination } from '@/components/Pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/cn';
import {
  STATUS_LABEL,
  dutyLabel,
  genderLabel,
  roleLabel,
  statusTone,
  type Paged,
  type PersonItem,
} from './types';

export interface MemberTableProps {
  data: Paged<PersonItem> | undefined;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  page: number;
  size: number;
  onPageChange: (page: number) => void;
  /** 班长可编辑角色/职务/状态 */
  canEdit: boolean;
  onEdit: (person: PersonItem) => void;
  /** 点姓名看详情 */
  onDetail?: (person: PersonItem) => void;
}

/** 花名册：≥768 表格，<768 卡片 */
export function MemberTable({
  data,
  loading,
  error,
  onRetry,
  page,
  size,
  onPageChange,
  canEdit,
  onEdit,
  onDetail,
}: MemberTableProps) {
  const columns: Column<PersonItem>[] = [
    {
      key: 'sno',
      header: '学号',
      width: '128px',
      cell: (row) => <span className="font-mono text-[12px] text-fg">{row.sno}</span>,
    },
    {
      key: 'name',
      header: '姓名',
      width: '120px',
      cell: (row) =>
        onDetail ? (
          <button
            type="button"
            onClick={() => onDetail(row)}
            className="truncate text-left text-[13px] font-medium text-fg underline-offset-2 hover:text-brand hover:underline"
          >
            {row.name}
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <span className="truncate text-[13px] font-medium text-fg">{row.name}</span>
          </div>
        ),
    },
    {
      key: 'gender',
      header: '性别',
      width: '64px',
      align: 'center',
      hideBelow: 'sm',
      cell: (row) => <span className="text-fg-muted">{genderLabel(row.gender)}</span>,
    },
    {
      key: 'phone',
      header: '手机',
      width: '128px',
      hideBelow: 'lg',
      cell: (row) =>
        row.phone ? (
          <a
            href={`tel:${row.phone}`}
            className="inline-flex items-center gap-1 font-mono text-[12px] text-fg-muted hover:text-brand"
          >
            <PhoneCall className="size-3" aria-hidden />
            {row.phone}
          </a>
        ) : (
          <span className="text-fg-subtle">—</span>
        ),
    },
    {
      key: 'status',
      header: '状态',
      width: '84px',
      align: 'center',
      cell: (row) => (
        <Badge tone={statusTone(row.status)} dot>
          {STATUS_LABEL[row.status] ?? row.status}
        </Badge>
      ),
    },
    {
      key: 'role',
      header: '班内角色',
      width: '96px',
      align: 'center',
      cell: (row) => (
        <Badge tone={row.role === 'class_admin' ? 'brand' : row.role === 'class_officer' ? 'accent' : 'neutral'}>
          {roleLabel(row.role)}
        </Badge>
      ),
    },
    {
      key: 'duty',
      header: '职务',
      width: '96px',
      hideBelow: 'sm',
      cell: (row) => <span className="text-fg-muted">{dutyLabel(row.duty)}</span>,
    },
  ];

  if (canEdit) {
    columns.push({
      key: 'actions',
      header: '操作',
      width: '80px',
      align: 'right',
      cell: (row) => (
        <Button variant="ghost" size="sm" onClick={() => onEdit(row)}>
          <Pencil className="size-3.5" aria-hidden />
          编辑
        </Button>
      ),
    });
  }

  return (
    <>
      <div className="hidden md:block">
        <DataTable
          columns={columns}
          rows={data?.items}
          rowKey={(row) => `${row.classCode}-${row.sno}`}
          loading={loading}
          error={error}
          onRetry={onRetry}
          emptyTitle="没有匹配的成员"
          emptyDescription="换个学号/姓名再搜，或由班长新增成员。"
          footer={
            data ? (
              <Pagination page={page} size={size} total={data.total} onChange={onPageChange} />
            ) : null
          }
        />
      </div>

      {/* <768：卡片 */}
      <div className="space-y-2 md:hidden">
        {error ? (
          <div className="rounded-card border border-border bg-surface p-4 text-center">
            <p className="text-[13px] font-medium text-fg">加载失败</p>
            <p className="mt-1 text-[12px] text-fg-muted">{error}</p>
            {onRetry ? (
              <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
                重试
              </Button>
            ) : null}
          </div>
        ) : loading && !data?.items.length ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-20 animate-pulse rounded-card bg-surface-2" />
            ))}
          </div>
        ) : !data?.items.length ? (
          <EmptyState title="没有匹配的成员" description="换个学号/姓名再搜，或由班长新增成员。" />
        ) : (
          data.items.map((row) => (
            <div key={`${row.classCode}-${row.sno}`} className="rounded-card border border-border bg-surface p-3 shadow-card">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-[14px] font-medium text-fg">{row.name}</p>
                  <p className="font-mono text-[11px] text-fg-subtle">{row.sno}</p>
                </div>
                <Badge tone={statusTone(row.status)} dot>
                  {STATUS_LABEL[row.status] ?? row.status}
                </Badge>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
                <Badge tone={row.role === 'class_admin' ? 'brand' : row.role === 'class_officer' ? 'accent' : 'neutral'}>
                  {roleLabel(row.role)}
                </Badge>
                <span>{dutyLabel(row.duty)}</span>
                <span>·</span>
                <span>{genderLabel(row.gender)}</span>
                {row.phone ? (
                  <a href={`tel:${row.phone}`} className="font-mono text-fg-muted">
                    {row.phone}
                  </a>
                ) : null}
              </div>
              {canEdit ? (
                <Button
                  variant="outline"
                  size="sm"
                  className={cn('mt-2.5 min-h-[44px] w-full')}
                  onClick={() => onEdit(row)}
                  leftIcon={<Pencil className="size-4" />}
                >
                  编辑角色 / 职务 / 状态
                </Button>
              ) : null}
            </div>
          ))
        )}
        {data && data.total > 0 ? (
          <div className="rounded-card border border-border bg-surface px-3 py-2">
            <Pagination page={page} size={size} total={data.total} onChange={onPageChange} />
          </div>
        ) : null}
      </div>
    </>
  );
}
