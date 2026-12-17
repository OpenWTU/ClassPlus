import { useQuery } from '@tanstack/react-query';
import { History, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { api, errorMessage } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import {
  formatBytes,
  formatTime,
  type FileItem,
  type FileSpace,
  type FileVersionsResult,
} from './types';

export interface FileVersionsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string;
  space: FileSpace;
  file: FileItem | null;
}

/**
 * 文件版本历史（`GET /files/versions`）。
 *
 * 这个接口早就有了但前端一直没接，所以「同一个文件被覆盖过几次」在界面上是隐形的：
 * 班委把资料传错一次、又传一次，看起来只是"更新了"，没人知道上一版还在。
 *
 * 展示口径：
 *   - 最新版在最上面，标「当前」；
 *   - 每版显示大小、上传人、时间、sha256 前 12 位（核对是否真的换了内容）；
 *   - sha256 相同的相邻版本会提示「内容与上一版相同」——常见于重复上传。
 */
export function FileVersionsDialog({
  open,
  onOpenChange,
  classCode,
  space,
  file,
}: FileVersionsDialogProps) {
  const path = file?.path ?? '';

  const versions = useQuery({
    queryKey: [...queryKeys.files(classCode, space, ''), 'versions', path],
    queryFn: () =>
      api.get<FileVersionsResult>('/files/versions', {
        query: { classCode, space, path },
      }),
    enabled: open && Boolean(classCode) && Boolean(path),
  });

  const items = versions.data?.items ?? [];
  const currentVer = versions.data?.currentVer ?? 0;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="版本历史"
      description={file ? file.name : undefined}
      footer={
        <>
          <Button
            variant="outline"
            leftIcon={<RefreshCw className="size-4" />}
            loading={versions.isFetching}
            onClick={() => void versions.refetch()}
          >
            刷新
          </Button>
          <Button onClick={() => onOpenChange(false)}>关闭</Button>
        </>
      }
    >
      {versions.isError ? (
        <div className="space-y-2 py-6 text-center">
          <p className="text-[13px] font-medium text-fg">版本记录加载失败</p>
          <p className="text-[12px] text-fg-muted">{errorMessage(versions.error)}</p>
        </div>
      ) : versions.isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full rounded-[10px]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<History className="size-5" />}
          title="还没有历史版本"
          description="重复上传同名文件时，旧版本会留在这里，不会被直接覆盖掉。"
        />
      ) : (
        <ul className="space-y-2">
          {items.map((item, index) => {
            const isCurrent = item.version === currentVer;
            // 相邻两版 sha256 相同 = 内容没变，只是重传了一次
            const prev = items[index + 1];
            const sameAsPrev = Boolean(prev && prev.sha256 && item.sha256 === prev.sha256);
            return (
              <li
                key={item.version}
                className="rounded-[10px] border border-border px-3 py-2.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-medium text-fg">第 {item.version} 版</span>
                  {isCurrent ? <Badge tone="success">当前</Badge> : null}
                  {sameAsPrev ? <Badge tone="neutral">内容与上一版相同</Badge> : null}
                  <span className="ml-auto tabular-nums text-[12px] text-fg-muted">
                    {formatBytes(item.size)}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-fg-subtle">
                  <span>{formatTime(item.createdAt)}</span>
                  {item.createdBy ? <span>上传人 {item.createdBy}</span> : null}
                  {item.sha256 ? <span className="font-mono">{item.sha256.slice(0, 12)}</span> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
