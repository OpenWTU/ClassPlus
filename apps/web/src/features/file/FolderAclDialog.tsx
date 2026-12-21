import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, RefreshCw, ShieldCheck, Unlock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { InlineNotice } from '@/components/ui';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import type { FileSpace } from './types';

/**
 * 文件夹权限设置（班长及以上）。
 *
 * 班务区里哪些能给全班看、哪些只能班委看，是会变的 —— 报销材料、评优名单
 * 这类含隐私的东西不该靠代码写死，班长应该能自己按文件夹决定。
 */
const MODES = [
  {
    value: 'open',
    label: '公开',
    hint: '全班都能看文件名和内容',
    icon: Unlock,
  },
  {
    value: 'files-only',
    label: '仅文件名',
    hint: '同学只看得到文件名，下载和预览要班委权限',
    icon: Lock,
  },
  {
    value: 'officer-only',
    label: '仅班委',
    hint: '同学完全看不到这个文件夹',
    icon: ShieldCheck,
  },
] as const;

type Mode = (typeof MODES)[number]['value'];

export interface FolderAclDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string;
  space: FileSpace;
  /** 目标文件夹相对路径；'' 表示空间根 */
  path: string;
  folderName: string;
  onSaved?: () => void;
}

export function FolderAclDialog({
  open,
  onOpenChange,
  classCode,
  space,
  path,
  folderName,
  onSaved,
}: FolderAclDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<Mode>('open');
  /** 已回填过的「目标路径 + 服务端当前档位」：后台 refetch 结果没变时不覆盖用户正在选的档位 */
  const initRef = useRef<string | null>(null);

  // 读当前策略：list 返回本空间所有已设项，找出属于这个路径的那条
  const aclQuery = useQuery({
    queryKey: ['files', 'acl', classCode, space],
    queryFn: () =>
      api.get<{ items: { path: string; mode: Mode; updatedBy: string }[] }>('/files/acl', {
        query: { classCode, space },
      }),
    enabled: open && Boolean(classCode),
  });

  const current = aclQuery.data?.items.find((it) => it.path === path) ?? null;

  // 打开时回填当前档位：有自身策略用它，否则用上级继承值，都没有就 open
  // 数据还没到（首次加载/失败）时不回填，也不允许保存 —— 否则默认的 open
  // 会在用户没看见的情况下把原来的 officer-only 覆盖掉。
  useEffect(() => {
    if (!open) {
      initRef.current = null;
      return;
    }
    if (!aclQuery.data) return;
    const own = aclQuery.data.items.find((it) => it.path === path);
    const parent = aclQuery.data.items
      .filter((it) => it.path !== path && (it.path === '' || path.startsWith(`${it.path}/`)))
      .sort((a, b) => b.path.length - a.path.length)[0];
    const resolved = own?.mode ?? parent?.mode ?? 'open';
    // 服务端档位真变了（首次拿到数据 / 别人改过）才重新回填；同一档位的 refetch 不动表单
    const key = `${space}:${path}:${resolved}`;
    if (initRef.current === key) return;
    initRef.current = key;
    setMode(resolved);
  }, [open, space, path, aclQuery.data]);
  const inherited = aclQuery.data?.items
    .filter((it) => it.path !== path && (it.path === '' || path.startsWith(`${it.path}/`)))
    .sort((a, b) => b.path.length - a.path.length)[0];

  const save = useMutation({
    mutationFn: () => api.put('/files/acl', { classCode, space, path, mode }),
    onSuccess: () => {
      toast.success('权限已保存', `「${folderName}」现在是「${MODES.find((m) => m.value === mode)?.label}」`);
      void queryClient.invalidateQueries({ queryKey: ['files', 'acl', classCode, space] });
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      onOpenChange(false);
      onSaved?.();
    },
    onError: (err) => toast.error(errorMessage(err, '保存失败')),
  });

  const reset = useMutation({
    mutationFn: () => api.del('/files/acl', { query: { classCode, space, path } }),
    onSuccess: () => {
      toast.success('已恢复继承', `「${folderName}」将跟随上级目录的权限`);
      void queryClient.invalidateQueries({ queryKey: ['files', 'acl', classCode, space] });
      void queryClient.invalidateQueries({ queryKey: ['files'] });
      onOpenChange(false);
      onSaved?.();
    },
    onError: (err) => toast.error(errorMessage(err, '操作失败')),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="文件夹权限"
      description={`${folderName || '根目录'} · 决定谁能看到这里的内容`}
      dismissible={!save.isPending && !reset.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={save.isPending}>
            取消
          </Button>
          {current ? (
            <Button variant="outline" loading={reset.isPending} onClick={() => reset.mutate()}>
              恢复继承
            </Button>
          ) : null}
          <Button
            loading={save.isPending}
            disabled={!aclQuery.data || aclQuery.isError}
            onClick={() => save.mutate()}
          >
            保存
          </Button>
        </>
      }
    >
      {aclQuery.isLoading ? (
        <div className="space-y-2.5">
          <Skeleton className="h-9 w-full rounded-[8px]" />
          <Skeleton className="h-14 w-full rounded-[10px]" />
          <Skeleton className="h-14 w-full rounded-[10px]" />
          <Skeleton className="h-14 w-full rounded-[10px]" />
        </div>
      ) : aclQuery.isError ? (
        <InlineNotice
          tone="danger"
          title="无法读取当前权限配置"
          action={
            <Button
              size="sm"
              variant="outline"
              leftIcon={<RefreshCw className="size-3.5" />}
              onClick={() => void aclQuery.refetch()}
            >
              重试
            </Button>
          }
        >
          {errorMessage(aclQuery.error)}
        </InlineNotice>
      ) : (
        <div className="space-y-3">
          {current ? (
            <p className="rounded-[8px] bg-surface-2 px-2.5 py-2 text-[12px] text-fg-muted">
              当前：<span className="font-medium text-fg">{MODES.find((m) => m.value === current.mode)?.label}</span>
              <span className="text-fg-subtle"> · 由 {current.updatedBy} 设置</span>
            </p>
          ) : inherited ? (
            <p className="rounded-[8px] bg-surface-2 px-2.5 py-2 text-[12px] text-fg-muted">
              当前继承自上级「{inherited.path || '根目录'}」：
              <span className="font-medium text-fg">{MODES.find((m) => m.value === inherited.mode)?.label}</span>
            </p>
          ) : (
            <p className="rounded-[8px] bg-surface-2 px-2.5 py-2 text-[12px] text-fg-muted">
              {space === 'admin'
                ? '当前跟随空间默认：同学只看得到文件名，班委可看可下'
                : '当前跟随空间默认：本班成员可看可下，班委可改'}
            </p>
          )}

          <div className="space-y-1.5">
            {MODES.map((item) => {
              const Icon = item.icon;
              const active = mode === item.value || (!mode && current?.mode === item.value);
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setMode(item.value)}
                  className={cn(
                    'flex w-full items-start gap-2.5 rounded-[10px] border px-3 py-2.5 text-left transition-colors',
                    active
                      ? 'border-brand/40 bg-brand-soft/40'
                      : 'border-border hover:border-brand/25 hover:bg-surface-hover',
                  )}
                >
                  <Icon className={cn('mt-0.5 size-4 shrink-0', active ? 'text-brand' : 'text-fg-subtle')} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-fg">{item.label}</span>
                    <span className="mt-0.5 block text-[11px] leading-relaxed text-fg-muted">{item.hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </Dialog>
  );
}
