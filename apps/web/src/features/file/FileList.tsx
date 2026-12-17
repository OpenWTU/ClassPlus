import { Download, FolderOpen, History, Lock, Trash2 } from 'lucide-react';
import { DataTable, type Column } from '@/components/DataTable';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/cn';
import { FileIcon } from './FileIcon';
import { formatBytes, formatTime, type FileItem } from './types';

export interface FileListProps {
  items: FileItem[] | undefined;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  onOpenDir: (item: FileItem) => void;
  onDownload: (item: FileItem) => void;
  onDelete: (item: FileItem) => void;
  /** 开始/结束编辑：给文件加锁，避免两人同时改同一份 */
  onStartEdit?: (item: FileItem) => void;
  onStopEdit?: (item: FileItem) => void;
  /** 当前持有锁的路径（自己加的） */
  lockedPath?: string | null;
  lockingPath?: string | null;
  /** 打开版本历史（仅文件；只有一版时调用方可以不传） */
  onVersions?: (item: FileItem) => void;
  /** 班务/公共空间需要班委及以上才可删 */
  canDelete: boolean;
  /** 能否看内容；班务区对同学为 false，下载/版本按钮隐藏 */
  canReadContent?: boolean;
  /** 点了受限文件时的提示（班务区对同学） */
  onLockedContent?: (item: FileItem) => void;
  /** 班长及以上：给文件夹设权限 */
  onSetAcl?: (item: FileItem) => void;
  /** 已设过策略的文件夹路径 → 档位标签，用于行内标锁 */
  aclOf?: Record<string, string>;
  downloadingPath?: string | null;
}

/** 目录内条目列表：≥768 表格，<768 卡片 */
export function FileList({
  items,
  loading,
  error,
  onRetry,
  onOpenDir,
  onDownload,
  onDelete,
  onVersions,
  canDelete,
  canReadContent = true,
  onLockedContent,
  onSetAcl,
  aclOf,
  downloadingPath,
  onStartEdit,
  onStopEdit,
  lockedPath,
  lockingPath,
}: FileListProps) {
  const columns: Column<FileItem>[] = [
    {
      key: 'name',
      header: '名称',
      cell: (row) => (
        <div className="flex min-w-0 items-center gap-2.5">
          <FileIcon item={row} />
          <div className="min-w-0">
            <p
              className={cn(
                'truncate text-[13px]',
                row.isDir ? 'font-medium text-fg' : 'text-fg',
              )}
              title={row.name}
            >
              {row.name}
            </p>
            <p className="truncate font-mono text-[11px] text-fg-subtle">{row.path}</p>
          </div>
          {row.lockedBy ? (
            <Badge tone="warning" className="shrink-0">
              <Lock className="size-3" aria-hidden />
              {row.lockedBy} 编辑中
            </Badge>
          ) : null}
        </div>
      ),
    },
    {
      key: 'size',
      header: '大小',
      width: '96px',
      align: 'right',
      hideBelow: 'sm',
      cell: (row) => (
        <span className="tabular-nums text-fg-muted">{row.isDir ? '—' : formatBytes(row.size)}</span>
      ),
    },
    {
      key: 'updatedAt',
      header: '修改时间',
      width: '140px',
      align: 'right',
      hideBelow: 'md',
      cell: (row) => <span className="tabular-nums text-fg-muted">{formatTime(row.updatedAt)}</span>,
    },
    {
      key: 'actions',
      header: '操作',
      width: '132px',
      align: 'right',
      cell: (row) => {
        const canDeleteRow = canDelete && row.canDelete !== false;
        return (
        <div className="flex items-center justify-end gap-1">
          {row.isDir ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => onOpenDir(row)}>
                <FolderOpen className="size-3.5" aria-hidden />
                打开
              </Button>
              {onSetAcl ? (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`设置 ${row.name} 的访问权限`}
                  onClick={() => onSetAcl(row)}
                >
                  <Lock className="size-3.5" aria-hidden />
                  {aclOf?.[row.path] ?? '权限'}
                </Button>
              ) : null}
            </>
          ) : (
            canReadContent ? (
              <Button
                variant="ghost"
                size="sm"
                loading={downloadingPath === row.path}
                onClick={() => onDownload(row)}
              >
                <Download className="size-3.5" aria-hidden />
                下载
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                className="text-fg-subtle"
                aria-label={`${row.name} 的内容仅班委可查看`}
                onClick={() => onLockedContent?.(row)}
              >
                <Lock className="size-3.5" aria-hidden />
                仅班委
              </Button>
            )
          )}
          {/*
            版本入口只在「真的有多版」时出现：单版文件挂个历史按钮纯噪音。
            `currentVer > 1` 由后端列表直接给，前端不额外请求。
          */}
          {onVersions && canReadContent && !row.isDir && row.currentVer > 1 ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`查看 ${row.name} 的版本历史（共 ${row.currentVer} 版）`}
              onClick={() => onVersions(row)}
            >
              <History className="size-3.5" aria-hidden />
              {row.currentVer} 版
            </Button>
          ) : null}
          {/* 桌面端同样提供编辑锁入口（与移动端卡片一致），仅对可写且未被他人锁定的文件显示 */}
          {canDeleteRow && !row.isDir && onStartEdit && onStopEdit ? (
            lockedPath === row.path ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`结束编辑 ${row.name}`}
                onClick={() => onStopEdit(row)}
              >
                结束编辑
              </Button>
            ) : row.lockedBy ? null : (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`开始编辑 ${row.name}`}
                loading={lockingPath === row.path}
                onClick={() => onStartEdit(row)}
              >
                编辑
              </Button>
            )
          ) : null}
          {canDeleteRow ? (
            <Button
              variant="ghost"
              size="sm"
              className="text-danger hover:bg-danger-soft"
              onClick={() => onDelete(row)}
            >
              <Trash2 className="size-3.5" aria-hidden />
            </Button>
          ) : null}
        </div>
        );
      },
    },
  ];

  return (
    <>
      <div className="hidden md:block">
        <DataTable
          columns={columns}
          rows={items}
          rowKey={(row) => row.path}
          loading={loading}
          error={error}
          onRetry={onRetry}
          emptyTitle="这个目录还是空的"
          emptyDescription="上传文件或新建文件夹后，内容会出现在这里。"
          onRowClick={(row) => {
            if (row.isDir) onOpenDir(row);
          }}
        />
      </div>

      {/* <768：卡片视图 */}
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
        ) : loading && !items?.length ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-card bg-surface-2" />
            ))}
          </div>
        ) : !items?.length ? (
          <EmptyState
            title="这个目录还是空的"
            description="上传文件或新建文件夹后，内容会出现在这里。"
          />
        ) : (
          items.map((row) => (
            <div
              key={row.path}
              className="flex items-center gap-2.5 rounded-card border border-border bg-surface p-3 shadow-card"
            >
              <FileIcon item={row} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-fg">{row.name}</p>
                <p className="mt-0.5 truncate text-[11px] text-fg-subtle">
                  {row.isDir ? '文件夹' : formatBytes(row.size)} · {formatTime(row.updatedAt)}
                  {!row.isDir && row.currentVer > 1 ? ` · 第 ${row.currentVer} 版` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {row.isDir ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-[44px] min-w-[44px]"
                    aria-label={`打开 ${row.name}`}
                    onClick={() => onOpenDir(row)}
                  >
                    <FolderOpen className="size-4" aria-hidden />
                  </Button>
                ) : (
                  canReadContent ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="min-h-[44px] min-w-[44px]"
                      aria-label={`下载 ${row.name}`}
                      loading={downloadingPath === row.path}
                      onClick={() => onDownload(row)}
                    >
                      <Download className="size-4" aria-hidden />
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      className="min-h-[44px] min-w-[44px] text-fg-subtle"
                      aria-label={`${row.name} 的内容仅班委可查看`}
                      onClick={() => onLockedContent?.(row)}
                    >
                      <Lock className="size-4" aria-hidden />
                    </Button>
                  )
                )}
                {/* 加锁是写操作：班务区只读同学 / 无权删除他人条目时不显示 */}
                {canDelete && row.canDelete !== false && onStartEdit && onStopEdit && !row.isDir ? (
                  lockedPath === row.path ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="min-h-[44px]"
                      aria-label={`结束编辑 ${row.name}`}
                      onClick={() => onStopEdit(row)}
                    >
                      结束编辑
                    </Button>
                  ) : row.lockedBy ? null : (
                    <Button
                      variant="outline"
                      size="sm"
                      className="min-h-[44px]"
                      aria-label={`开始编辑 ${row.name}`}
                      loading={lockingPath === row.path}
                      onClick={() => onStartEdit(row)}
                    >
                      编辑
                    </Button>
                  )
                ) : null}
                {canDelete && row.canDelete !== false ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-[44px] min-w-[44px] text-danger"
                    aria-label={`删除 ${row.name}`}
                    onClick={() => onDelete(row)}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                ) : null}
              </div>
            </div>
          ))
        )}
      </div>
    </>
  );
}
