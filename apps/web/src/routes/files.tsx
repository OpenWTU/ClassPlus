import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CloudOff,
  FolderPlus,
  HardDrive,
  RefreshCw,
  ServerCrash,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { WeChatGuideBanner } from '@/components/WeChatGuideBanner';
import {
  Badge,
  Button,
  Card,
  Dialog,
  Field,
  FilterBar,
  Input,
  PageContainer,
  QuickPills,
  useToast,
} from '@/components/ui';
import { FileBreadcrumb } from '@/features/file/FileBreadcrumb';
import { FileList } from '@/features/file/FileList';
import { FileVersionsDialog } from '@/features/file/FileVersionsDialog';
import { FolderAclDialog } from '@/features/file/FolderAclDialog';
import { UploadPanel } from '@/features/file/UploadPanel';
import {
  FILE_SPACES,
  SPACE_HINT,
  SPACE_LABEL,
  formatBytes,
  joinPath,
  type FileItem,
  type FileListResult,
  type FileSpace,
} from '@/features/file/types';
import { ApiError, api, errorMessage } from '@/lib/api';
import { useAuth, useClassCode } from '@/lib/auth';
import { triggerDownload, type DownloadLink } from '@/lib/download';
import { queryKeys } from '@/lib/query';

const ROLE_RANK: Record<string, number> = {
  guest: 0,
  student: 1,
  class_officer: 2,
  class_admin: 3,
  cross_class_admin: 4,
  platform_admin: 5,
  super_admin: 6,
};

function isStorageUnavailable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.code === 'storage_unavailable' || error.status === 503;
}

function missingEnvOf(error: unknown): string[] {
  if (!(error instanceof ApiError)) return [];
  const details = error.details as { missing?: unknown } | undefined;
  const missing = details?.missing;
  return Array.isArray(missing) ? missing.filter((m): m is string => typeof m === 'string') : [];
}

/** 受保护路由：文件 `/files`（全端响应式重构版） */
export function FilesPage() {
  const { currentWorkspace, platform } = useAuth();
  const classCode = useClassCode();
  const toast = useToast();
  const queryClient = useQueryClient();

  const rank = platform ? 5 : ROLE_RANK[currentWorkspace?.role ?? 'guest'] ?? 1;
  const canOfficer = rank >= 2;
  const canManage = rank >= 3;

  const [space, setSpace] = useState<FileSpace>('public');
  const [path, setPath] = useState('');
  const [downloadPath, setDownloadPath] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FileItem | null>(null);
  const [versionsTarget, setVersionsTarget] = useState<FileItem | null>(null);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [folderError, setFolderError] = useState('');
  const [deleting, setDeleting] = useState(false);

  const list = useQuery({
    queryKey: queryKeys.files(classCode, space, path),
    queryFn: () =>
      api.get<FileListResult>('/files', {
        query: { classCode: classCode ?? undefined, space, path: path || undefined },
      }),
    enabled: Boolean(classCode),
    retry: (failureCount, error) => (isStorageUnavailable(error) ? false : failureCount < 1),
  });

  const storageDown = isStorageUnavailable(list.error);
  const missingEnv = missingEnvOf(list.error);

  const resolvedPath = list.data?.path ?? path;
  const writable = space !== 'admin' || canOfficer;
  const canSetFolderAcl = canManage && space !== 'personal';

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.files(classCode, space, path) });
  }, [queryClient, classCode, space, path]);

  const openDir = useCallback((item: FileItem) => {
    setPath(item.path);
  }, []);

  const download = useCallback(
    async (item: FileItem) => {
      if (!classCode) return;
      setDownloadPath(item.path);
      try {
        const link = await api.get<DownloadLink>('/files/download-url', {
          query: { classCode, space, path: item.path, inline: '0' },
        });
        triggerDownload(link.url, link.name || item.name);
      } catch (err) {
        toast.error(
          isStorageUnavailable(err) ? '对象存储尚未就绪，暂时无法下载' : errorMessage(err, '下载失败'),
        );
      } finally {
        setDownloadPath(null);
      }
    },
    [classCode, space, toast],
  );

  const [lockedPath, setLockedPath] = useState<string | null>(null);
  const [aclTarget, setAclTarget] = useState<{ path: string; name: string } | null>(null);

  const aclQuery = useQuery({
    queryKey: ['files', 'acl', classCode, space],
    queryFn: () =>
      api.get<{ items: { path: string; mode: string }[] }>('/files/acl', {
        query: { classCode: classCode as string, space },
      }),
    enabled: Boolean(classCode) && canManage && space !== 'personal',
    staleTime: 30_000,
  });

  const [lockingPath, setLockingPath] = useState<string | null>(null);
  const lockGenRef = useRef(0);
  const lockReqRef = useRef<{ id: number; path: string } | null>(null);
  const lockReqSeqRef = useRef(0);

  useEffect(() => {
    lockGenRef.current += 1;
    lockReqRef.current = null;
    setLockingPath(null);
    setPath('');
    setLockedPath(null);
    setDownloadPath(null);
    setDeleteTarget(null);
    setVersionsTarget(null);
    setAclTarget(null);
    setMkdirOpen(false);
    setFolderName('');
    setFolderError('');
  }, [classCode, space]);

  const startEdit = useCallback(
    async (target: { path: string; name: string }) => {
      if (!classCode) return;
      if (lockedPath && lockedPath !== target.path) {
        toast.info('请先结束当前文件的编辑', '同一时间只跟踪一份文件的编辑锁，先解锁再编辑另一份');
        return;
      }
      if (lockReqRef.current) {
        if (lockReqRef.current.path !== target.path) toast.info('加锁请求处理中', '请稍候再试');
        return;
      }
      const gen = lockGenRef.current;
      const reqClass = classCode;
      const reqSpace = space;
      const reqId = ++lockReqSeqRef.current;
      lockReqRef.current = { id: reqId, path: target.path };
      setLockingPath(target.path);
      try {
        await api.post('/files/lock', {
          classCode: reqClass,
          space: reqSpace,
          path: target.path,
          ttlMin: 30,
        });
        if (lockGenRef.current !== gen) {
          void api
            .del('/files/lock', { query: { classCode: reqClass, space: reqSpace, path: target.path } })
            .catch(() => undefined);
          return;
        }
        setLockedPath(target.path);
        toast.success(`已加锁「${target.name}」`, '别人会看到「你 编辑中」，30 分钟内有效');
        refresh();
      } catch (err) {
        if (lockGenRef.current === gen) toast.error(errorMessage(err, '加锁失败：可能已被他人占用'));
      } finally {
        if (lockReqRef.current?.id === reqId) lockReqRef.current = null;
        if (lockGenRef.current === gen) setLockingPath(null);
      }
    },
    [classCode, lockedPath, refresh, space, toast],
  );

  const stopEdit = useCallback(
    async (target: { path: string; name: string }) => {
      if (!classCode) return;
      const gen = lockGenRef.current;
      try {
        await api.del('/files/lock', { query: { classCode, space, path: target.path } });
        if (lockGenRef.current === gen) setLockedPath(null);
        toast.success(`已解锁「${target.name}」`);
        refresh();
      } catch (err) {
        toast.error(errorMessage(err, '解锁失败'));
      }
    },
    [classCode, refresh, space, toast],
  );

  useEffect(() => {
    if (!lockedPath || !classCode) return;
    const timer = setInterval(() => {
      void api
        .post('/files/lock/heartbeat', { classCode, space, path: lockedPath })
        .catch(() => setLockedPath(null));
    }, 60_000);
    return () => clearInterval(timer);
  }, [classCode, lockedPath, space]);

  const confirmDelete = useCallback(async () => {
    if (!deleteTarget || !classCode) return;
    setDeleting(true);
    try {
      await api.del('/files', {
        query: { classCode, space, path: deleteTarget.path },
      });
      toast.success(`已删除「${deleteTarget.name}」`, '软删：对象与记录仍可追溯');
      setDeleteTarget(null);
      refresh();
    } catch (err) {
      toast.error(
        isStorageUnavailable(err) ? '对象存储尚未就绪，暂时无法删除' : errorMessage(err, '删除失败'),
      );
    } finally {
      setDeleting(false);
    }
  }, [classCode, deleteTarget, refresh, space, toast]);

  const createFolder = useCallback(async () => {
    const name = folderName.trim();
    if (!name) {
      setFolderError('请输入文件夹名称');
      return;
    }
    if (name.includes('/') || name === '.' || name === '..') {
      setFolderError('名称不能包含 / 或为 . / ..');
      return;
    }
    if (name.length > 120) {
      setFolderError('名称最长 120 个字符');
      return;
    }
    try {
      await api.post('/files/mkdir', {
        classCode,
        space,
        path: joinPath(resolvedPath, name),
      });
      toast.success('文件夹已创建');
      setMkdirOpen(false);
      setFolderName('');
      refresh();
    } catch (err) {
      setFolderError(
        isStorageUnavailable(err) ? '对象存储尚未就绪，暂时无法创建目录' : errorMessage(err, '创建失败'),
      );
    }
  }, [classCode, folderName, refresh, resolvedPath, space, toast]);

  const fileCount = useMemo(
    () => (list.data?.items ?? []).filter((item) => !item.isDir).length,
    [list.data],
  );
  const totalSize = useMemo(
    () =>
      (list.data?.items ?? [])
        .filter((item) => !item.isDir)
        .reduce((sum, item) => sum + (Number.isFinite(item.size) ? item.size : 0), 0),
    [list.data],
  );

  return (
    <PageContainer>
      <WeChatGuideBanner scene="班级文件下载与预览" />
      <PageHeader
        title="文件"
        description={
          classCode
            ? `${SPACE_LABEL[space]}空间 · ${SPACE_HINT[space]}`
            : '还没有绑定班级工作区'
        }
        actions={
          <>
            {writable && !storageDown ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setFolderName('');
                  setFolderError('');
                  setMkdirOpen(true);
                }}
                leftIcon={<FolderPlus className="size-3.5" />}
              >
                新建文件夹
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="刷新"
              onClick={() => void list.refetch()}
            >
              <RefreshCw className={list.isFetching ? 'size-4 animate-cp-spin' : 'size-4'} />
            </Button>
          </>
        }
      />

      <FilterBar
        actions={
          list.data ? (
            <Badge tone="neutral">
              {fileCount} 个文件 · {formatBytes(totalSize)}
            </Badge>
          ) : null
        }
      >
        <QuickPills
          aria-label="文件空间切换"
          value={space}
          onChange={(nextSpace) => {
            if (nextSpace === space) return;
            setSpace(nextSpace);
            setPath('');
          }}
          options={FILE_SPACES.map((value) => ({
            value,
            label: value === 'admin' && !canOfficer ? `${SPACE_LABEL[value]}（只读）` : SPACE_LABEL[value],
          }))}
        />
      </FilterBar>

      <FileBreadcrumb space={space} path={resolvedPath} onNavigate={setPath} />

      {storageDown ? (
        <Card className="mx-auto max-w-xl text-center">
          <div className="flex flex-col items-center gap-2 py-4">
            <span className="flex size-12 items-center justify-center rounded-full bg-warning-soft text-warning">
              <ServerCrash className="size-6" aria-hidden />
            </span>
            <h2 className="text-[16px] font-semibold text-fg">对象存储尚未就绪</h2>
            <p className="max-w-md text-[13px] leading-relaxed text-fg-muted">
              后端返回{' '}
              <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[12px]">
                503 storage_unavailable
              </code>
              ：MinIO / 对象存储还没配置好。文件相关接口会受影响，但班级其他功能不受影响。
            </p>
            {missingEnv.length > 0 ? (
              <p className="max-w-md text-[12px] text-fg-subtle">
                缺少环境变量：
                {missingEnv.map((name) => (
                  <code key={name} className="mx-0.5 rounded bg-surface-2 px-1 py-0.5 font-mono">
                    {name}
                  </code>
                ))}
              </p>
            ) : null}
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
              <Button
                onClick={() => void list.refetch()}
                loading={list.isFetching}
                leftIcon={<RefreshCw className="size-4" />}
              >
                重新检测
              </Button>
              <Badge tone="outline">
                <CloudOff className="size-3" aria-hidden />
                降级模式：不会白屏
              </Badge>
            </div>
            <p className="mt-1 text-[11px] text-fg-subtle">
              存储就绪后刷新本页即可恢复；上传队列不会被保留。
            </p>
          </div>
        </Card>
      ) : (
        <>
          <Card padding="sm">
            <UploadPanel
              classCode={classCode}
              space={space}
              dirPath={resolvedPath}
              canWrite={writable}
              onUploaded={refresh}
            />
          </Card>

          <FolderAclDialog
            open={Boolean(aclTarget)}
            onOpenChange={(open) => {
              if (!open) setAclTarget(null);
            }}
            classCode={classCode ?? ''}
            space={space}
            path={aclTarget?.path ?? ''}
            folderName={aclTarget?.name ?? ''}
            onSaved={() => void aclQuery.refetch()}
          />

          <FileList
            items={list.data?.items}
            loading={list.isLoading}
            error={list.error && !storageDown ? errorMessage(list.error, '目录加载失败') : null}
            onRetry={() => void list.refetch()}
            onOpenDir={openDir}
            onDownload={download}
            onDelete={setDeleteTarget}
            onStartEdit={startEdit}
            onStopEdit={stopEdit}
            lockedPath={lockedPath}
            lockingPath={lockingPath}
            onVersions={setVersionsTarget}
            canDelete={writable}
            downloadingPath={downloadPath}
            canReadContent={list.data?.canReadContent ?? true}
            onSetAcl={
              canSetFolderAcl
                ? (item) => setAclTarget({ path: item.path, name: item.name })
                : undefined
            }
            aclOf={ACL_LABEL_OF(aclQuery.data?.items)}
            onLockedContent={(item) =>
              toast.info(
                '内容仅班委可查看',
                `「${item.name}」在班务区，包含隐私材料，需要班委及以上权限才能打开。`,
              )
            }
          />

          <p className="flex items-center gap-1.5 px-1 text-[11.5px] text-fg-subtle">
            <HardDrive className="size-3.5 shrink-0" aria-hidden />
            删除的文件不会立刻从服务器清除，需要时可联系班长恢复。
          </p>
        </>
      )}

      <Dialog
        open={mkdirOpen}
        onOpenChange={setMkdirOpen}
        title="新建文件夹"
        description={`位置：${SPACE_LABEL[space]} / ${resolvedPath || '(根目录)'}`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setMkdirOpen(false)}>
              取消
            </Button>
            <Button onClick={createFolder}>创建</Button>
          </>
        }
      >
        <Field label="文件夹名称" htmlFor="cp-folder-name" error={folderError} required>
          <Input
            id="cp-folder-name"
            value={folderName}
            maxLength={120}
            placeholder="例如：课程资料"
            invalid={Boolean(folderError)}
            onChange={(event) => {
              setFolderName(event.target.value);
              setFolderError('');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void createFolder();
            }}
          />
        </Field>
      </Dialog>

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={`删除「${deleteTarget?.name ?? ''}」？`}
        description="后端为软删（置 deletedAt），对象与版本记录仍保留，可在需要时恢复。"
        dismissible={!deleting}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              取消
            </Button>
            <Button
              variant="danger"
              loading={deleting}
              onClick={confirmDelete}
              leftIcon={<Trash2 className="size-4" />}
            >
              确认删除
            </Button>
          </>
        }
      >
        {deleteTarget ? (
          <div className="rounded-[10px] bg-surface-2 p-3 text-[12px] text-fg-muted">
            <p className="font-mono text-fg">{deleteTarget.path}</p>
            <p className="mt-1">
              {deleteTarget.isDir ? '目录' : formatBytes(deleteTarget.size)}
              {deleteTarget.lockedBy ? ` · 正被 ${deleteTarget.lockedBy} 编辑` : ''}
            </p>
          </div>
        ) : null}
      </Dialog>

      <FileVersionsDialog
        open={Boolean(versionsTarget)}
        onOpenChange={(open) => {
          if (!open) setVersionsTarget(null);
        }}
        classCode={classCode ?? ''}
        space={space}
        file={versionsTarget}
      />
    </PageContainer>
  );
}

function ACL_LABEL_OF(items: { path: string; mode: string }[] | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  for (const it of items ?? []) {
    if (it.mode === 'open') continue;
    map[it.path] = it.mode === 'files-only' ? '仅文件名' : '仅班委';
  }
  return map;
}
