import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleCheck, CircleAlert, CloudUpload, RotateCcw, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import {
  CHUNK_SIZE,
  formatBytes,
  joinPath,
  type CompleteUploadResult,
  type FileSpace,
  type InitUploadResult,
} from './types';

type TaskStatus = 'pending' | 'uploading' | 'done' | 'error';

interface UploadTask {
  id: string;
  file: File;
  name: string;
  size: number;
  /** 0–100 */
  progress: number;
  status: TaskStatus;
  message?: string;
  /** 已上传的字节数（进度条下显示） */
  uploaded: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 分片上传单片：PUT /files/upload/:uploadId/chunk?index=N
 * body 必须是原始二进制（application/octet-stream）；单片失败按 3 次退避重试。
 */
async function putChunk(
  uploadId: string,
  index: number,
  blob: Blob,
  signal: AbortSignal,
  tries = 3,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await api.response('PUT', `/files/upload/${uploadId}/chunk`, {
        query: { index },
        body: blob,
        headers: { 'Content-Type': 'application/octet-stream' },
        signal,
      });
      return;
    } catch (err) {
      if (signal.aborted || attempt >= tries) throw err;
      await sleep(250 * attempt);
    }
  }
}

export interface UploadPanelProps {
  classCode: string | null;
  space: FileSpace;
  /** 目标目录（用列表接口返回的规范化 path） */
  dirPath: string;
  canWrite: boolean;
  /** 对象存储未就绪时整体禁用 */
  disabled?: boolean;
  onUploaded: () => void;
}

/**
 * 分片上传面板：拖拽或选择文件 → init → 逐片 PUT → complete。
 *
 * 关键点：
 *  - chunkSize 用 **init 返回的** 值（后端可能按自身策略给不同值），不是本地常量
 *  - 单片可重试；整体失败后可以从头重来（后端 uploadId 每次 init 重新生成）
 *  - 进度按「已完成分片字节 / 总字节」算，慢网下也是一条单调上升的线
 */
export function UploadPanel({
  classCode,
  space,
  dirPath,
  canWrite,
  disabled = false,
  onUploaded,
}: UploadPanelProps) {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const seq = useRef(0);
  /** taskId → AbortController：切目录/切班/卸载时中止旧目标的上传，不能让它静默写到旧目录 */
  const controllers = useRef(new Map<string, AbortController>());
  /** 目的地代次：切换目录/空间/班级时 +1，排队中尚未开始的任务据此停止 */
  const generation = useRef(0);
  /** 用户从队列里移除的 taskId：排队中的任务据此跳过，不再偷偷上传 */
  const removed = useRef(new Set<string>());

  const updateTask = useCallback((id: string, patch: Partial<UploadTask>) => {
    setTasks((prev) => prev.map((task) => (task.id === id ? { ...task, ...patch } : task)));
  }, []);

  const runTask = useCallback(
    async (taskId: string, file: File) => {
      if (!classCode) return;
      updateTask(taskId, { status: 'uploading', progress: 0, uploaded: 0, message: undefined });

      if (file.size <= 0) {
        updateTask(taskId, { status: 'error', message: '空文件（0 字节）无法上传' });
        return;
      }

      const controller = new AbortController();
      controllers.current.get(taskId)?.abort();
      controllers.current.set(taskId, controller);
      const { signal } = controller;

      try {
        // 1) init：服务端决定 uploadId 与 chunkSize，对象键永不出现在客户端
        const init = await api.post<InitUploadResult>(
          '/files/upload/init',
          {
            classCode,
            space,
            path: joinPath(dirPath, file.name),
            size: file.size,
            chunkSize: CHUNK_SIZE,
            mime: file.type || undefined,
          },
          { signal },
        );
        if (signal.aborted) return;

        const chunkSize = init.chunkSize > 0 ? init.chunkSize : CHUNK_SIZE;
        const total = Math.max(1, Math.ceil(file.size / chunkSize));

        // 2) 逐片 PUT（原始二进制）
        for (let index = 0; index < total; index += 1) {
          const start = index * chunkSize;
          const end = Math.min(start + chunkSize, file.size);
          const blob = file.slice(start, end);
          await putChunk(init.uploadId, index, blob, signal);
          if (signal.aborted) return;
          const uploaded = end;
          updateTask(taskId, {
            uploaded,
            progress: Math.min(99, Math.round((uploaded / file.size) * 100)),
          });
        }

        // 3) complete：服务端合并 + 校验大小，落库并建版本
        const done = await api.post<CompleteUploadResult>(
          `/files/upload/${init.uploadId}/complete`,
          { mime: file.type || undefined },
          { signal },
        );
        // 已完成落库后才被中止（例如刚好切走目录）：文件其实已经在旧目录里，
        // 仍要通知调用方刷新旧列表，不能当作什么都没发生过
        if (signal.aborted) {
          onUploaded();
          return;
        }

        updateTask(taskId, { status: 'done', progress: 100, uploaded: file.size });
        toast.success(`「${file.name}」上传完成`, `v${done.version} · ${formatBytes(done.size)}`);
        onUploaded();
      } catch (err) {
        // 主动中止（切目录/切班/卸载）不是失败，队列已经被清空，不再弹错误
        if (signal.aborted) return;
        updateTask(taskId, {
          status: 'error',
          message: errorMessage(err, '上传失败，可重试'),
        });
        toast.error(errorMessage(err, `「${file.name}」上传失败`));
      } finally {
        if (controllers.current.get(taskId) === controller) controllers.current.delete(taskId);
      }
    },
    [classCode, dirPath, onUploaded, space, toast, updateTask],
  );

  const enqueue = useCallback(
    (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0 || !classCode) return;
      // 个人空间根目录必须先拿到规范化后的学号目录，否则 init 的 path 为空会失败
      if (space === 'personal' && !dirPath) {
        toast.error('个人空间目录尚未加载完成', '请等文件列表出现后再选择文件');
        return;
      }
      const next: UploadTask[] = [];
      for (const file of Array.from(fileList)) {
        seq.current += 1;
        next.push({
          id: `upload-${seq.current}`,
          file,
          name: file.name,
          size: file.size,
          progress: 0,
          uploaded: 0,
          status: 'pending',
        });
      }
      // 不要截断：曾经 `.slice(0, 12)` 只裁显示队列，却仍会把被裁掉的任务全部传上去。
      setTasks((prev) => [...next, ...prev]);
      const gen = generation.current;
      // 顺序上传：1 核测试机上并发分片只会互相拖慢
      void (async () => {
        for (const task of next) {
          // 目的地已切换：还没开始的任务同样不能继续传到旧目录
          if (generation.current !== gen) break;
          // 用户已从队列移除的排队任务不再上传
          if (removed.current.has(task.id)) continue;
          await runTask(task.id, task.file);
        }
      })();
    },
    [classCode, dirPath, runTask, space, toast],
  );

  /**
   * 目的地身份：个人空间根目录在列表加载前是 ''，加载后由后端规范化为学号；
   * 这两者指向同一目的地，不能因此中止刚入队的上传。
   */
  const destKey = `${classCode ?? ''}\u0000${space}\u0000${
    space === 'personal' && dirPath === '' ? '\u0000root' : dirPath
  }`;
  const prevDestKey = useRef(destKey);

  // 目的地真的换了（含切班/切目录），中止还在跑的上传并清空队列；否则文件会静默写到旧目录
  useEffect(() => {
    // Map 实例整个生命周期不变，这里拿到的就是 controllers.current
    const activeControllers = controllers.current;
    const activeRemoved = removed.current;
    if (prevDestKey.current !== destKey) {
      prevDestKey.current = destKey;
      setTasks([]);
    }
    // 每次 effect 都要注册清理：目的地变化或组件卸载时中止在途上传
    return () => {
      generation.current += 1;
      for (const controller of activeControllers.values()) controller.abort();
      activeControllers.clear();
      activeRemoved.clear();
    };
  }, [destKey]);

  const active = tasks.filter((task) => task.status === 'uploading').length;

  /** 从队列移除：排队中的任务还要记进 removed（否则顺序上传循环仍会把它传上去） */
  const removeTask = (taskId: string) => {
    removed.current.add(taskId);
    const controller = controllers.current.get(taskId);
    if (controller) {
      controllers.current.delete(taskId);
      controller.abort();
    }
    setTasks((prev) => prev.filter((task) => task.id !== taskId));
  };

  if (!canWrite) {
    return (
      <div className="rounded-card border border-dashed border-border bg-surface-2/60 px-4 py-5 text-center">
        <p className="text-[13px] font-medium text-fg">当前空间只读</p>
        <p className="mt-1 text-[12px] text-fg-muted">
          班务区上传/新建文件夹需要班委及以上权限；公共空间与个人空间本班成员可写。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) inputRef.current?.click();
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(event) => {
          if (disabled) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          if (disabled) return;
          event.preventDefault();
          setDragging(false);
          enqueue(event.dataTransfer.files);
        }}
        className={cn(
          'flex min-h-[44px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-card border-2 border-dashed px-4 py-6 text-center transition-colors',
          disabled
            ? 'cursor-not-allowed border-border bg-surface-2/50 opacity-60'
            : dragging
              ? 'border-brand bg-brand-soft'
              : 'border-border bg-surface hover:border-brand/50 hover:bg-brand-soft/40',
        )}
      >
        <CloudUpload className="size-6 text-brand" aria-hidden />
        <p className="text-[13px] font-medium text-fg">
          {disabled ? '对象存储未就绪，暂不可上传' : '拖拽文件到这里，或点击选择'}
        </p>
        <p className="text-[11px] text-fg-subtle">
          分片 {formatBytes(CHUNK_SIZE)} · 单文件上限 2 GiB · 上传到{' '}
          <span className="font-mono">{joinPath(dirPath) || '(空间根)'}</span>
        </p>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          disabled={disabled}
          onChange={(event) => {
            enqueue(event.target.files);
            event.target.value = '';
          }}
        />
      </div>

      {tasks.length > 0 ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[12px] text-fg-subtle">
            <span>上传队列（{tasks.length}）</span>
            {active > 0 ? <Badge tone="brand">{active} 个进行中</Badge> : null}
          </div>
          {tasks.map((task) => (
            <div key={task.id} className="rounded-[10px] border border-border bg-surface px-2.5 py-2">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-fg" title={task.name}>
                  {task.name}
                </span>
                {task.status === 'done' ? (
                  <Badge tone="success" dot>
                    完成
                  </Badge>
                ) : task.status === 'error' ? (
                  <Badge tone="danger" dot>
                    失败
                  </Badge>
                ) : (
                  <span className="shrink-0 text-[11px] tabular-nums text-fg-muted">{task.progress}%</span>
                )}
                {task.status === 'error' ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="重试"
                    className="text-brand"
                    onClick={() => void runTask(task.id, task.file)}
                  >
                    <RotateCcw className="size-3.5" aria-hidden />
                  </Button>
                ) : null}
                {task.status !== 'uploading' ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="从队列移除"
                    onClick={() => removeTask(task.id)}
                  >
                    <X className="size-3.5" aria-hidden />
                  </Button>
                ) : null}
              </div>

              <Progress
                className="mt-1.5"
                size="sm"
                value={task.progress}
                tone={
                  task.status === 'error' ? 'danger' : task.status === 'done' ? 'success' : 'brand'
                }
              />

              <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-fg-subtle">
                <span className="truncate">
                  {formatBytes(task.uploaded)} / {formatBytes(task.size)}
                </span>
                {task.message ? (
                  <span className="flex min-w-0 items-center gap-1 text-danger">
                    <CircleAlert className="size-3 shrink-0" aria-hidden />
                    <span className="truncate">{task.message}</span>
                  </span>
                ) : task.status === 'done' ? (
                  <span className="flex items-center gap-1 text-success">
                    <CircleCheck className="size-3" aria-hidden />
                    已保存
                  </span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
