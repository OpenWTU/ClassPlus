import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Paperclip, Pencil, Pin, Share2, Trash2, Users } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Progress } from '@/components/ui/progress';
import { Sheet } from '@/components/ui/sheet';
import { Skeleton, SkeletonText } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { useClassCode } from '@/lib/auth';
import { caps } from '@/lib/capability';
import { cn } from '@/lib/cn';
import { triggerDownload, type DownloadLink } from '@/lib/download';
import { noticeApi } from './api';
import { noticeKeys } from './keys';
import { categoryMeta, formatDateTimeFull, formatRelative, isExpired } from './meta';
import type { NoticeAttachment, NoticeRow } from './types';

export interface NoticeDetailSheetProps {
  /** 选中的通知 id；null 关闭 */
  noticeId: string | null;
  /** 列表里已有的行（先渲染标题，避免详情加载时白屏） */
  preview?: NoticeRow | null;
  onOpenChange: (open: boolean) => void;
  /** 班委可见已读人数 / 名单 */
  canManage: boolean;
  /** 当前登录学号：作者本人也能编辑 / 删除自己的通知（与后端契约一致） */
  viewerSno?: string | null;
  /** 班委：打开编辑（PATCH /notices/:id），详情正文才是编辑的初值 */
  onEdit?: (notice: NoticeRow) => void;
  /** 班委：打开删除二次确认（DELETE /notices/:id） */
  onDelete?: (notice: NoticeRow) => void;
}

/**
 * 通知详情抽屉（右侧 Sheet，不新增路由）。
 * 打开即 `GET /notices/:id`——该接口会写已读回执，所以拿到数据后要把
 * 列表与未读数一起失效，卡片上的「未读」才会消失。
 */
export function NoticeDetailSheet({
  noticeId,
  preview,
  onOpenChange,
  canManage,
  viewerSno,
  onEdit,
  onDelete,
}: NoticeDetailSheetProps) {
  const classCode = useClassCode();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [downloading, setDownloading] = useState<string | null>(null);
  /** 同一时间只允许一个下载，避免单值 state 被并发请求互相清掉 */
  const downloadLock = useRef<string | null>(null);

  const detail = useQuery({
    queryKey: noticeKeys.detail(noticeId ?? 'none'),
    queryFn: () => noticeApi.detail(noticeId as string),
    enabled: Boolean(noticeId),
    staleTime: 0,
  });

  const reads = useQuery({
    queryKey: noticeKeys.reads(noticeId ?? 'none'),
    queryFn: () => noticeApi.reads(noticeId as string, detail.data?.totalMembers ?? 0),
    /*
      详情 GET 会写已读回执。必须等它落库后再拉已读名单，
      否则两个请求并行时名单可能还没算上当前用户，30s staleTime 内一直显示自己未读。
    */
    enabled: Boolean(noticeId) && canManage && Boolean(detail.data),
  });

  // 详情到手 = 已读回执已写，刷新列表与未读数
  const detailId = detail.data?.id ?? null;
  useEffect(() => {
    if (!detailId) return;
    void queryClient.invalidateQueries({ queryKey: noticeKeys.listPrefix });
    void queryClient.invalidateQueries({ queryKey: noticeKeys.unread(classCode) });
  }, [detailId, queryClient, classCode]);

  const download = useCallback(
    async (attachment: NoticeAttachment) => {
      if (!classCode || downloadLock.current) return;
      downloadLock.current = attachment.path;
      setDownloading(attachment.path);
      try {
        // 附件存在班级文件区，先换免鉴权直链再交给平台下载。
        // 不再走 blob —— Android WebView 对 `blob:` + `<a download>` 是静默失败的，
        // 详见 apps/web/src/lib/download.ts 的文件头注释。
        const link = await api.get<DownloadLink>('/files/download-url', {
          query: { classCode, space: 'admin', path: attachment.path, inline: '0' },
        });
        triggerDownload(link.url, link.name || attachment.name);
      } catch (err) {
        toast.error(errorMessage(err, '附件下载失败'));
      } finally {
        downloadLock.current = null;
        setDownloading(null);
      }
    },
    [classCode, toast],
  );

  const notice = detail.data ?? preview ?? null;
  const canEdit = canManage || Boolean(viewerSno && notice?.authorSno === viewerSno);
  const meta = categoryMeta(notice?.category);
  const expired = isExpired(notice?.expiresAt);
  const readTotal = reads.data?.totalMembers ?? notice?.totalMembers ?? 0;
  const readCount = reads.data?.readCount ?? notice?.readCount ?? 0;

  return (
    <Sheet
      open={Boolean(noticeId)}
      onOpenChange={onOpenChange}
      side="right"
      title={notice?.title ?? '通知详情'}
      description={
        notice
          ? `${notice.authorName || notice.authorSno || '未知作者'} · ${formatDateTimeFull(
              notice.publishedAt ?? notice.createdAt,
            )}`
          : undefined
      }
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {notice ? (
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<Share2 className="size-3.5" />}
                onClick={() => {
                  const summary = (notice.content ?? '').trim().slice(0, 140);
                  void caps.share
                    .text(notice.title, summary || notice.title, window.location.href)
                    .then((res) => {
                      if (res.ok && res.message) toast.success(res.message);
                    });
                }}
              >
                分享
              </Button>
            ) : null}
            {canEdit && notice ? (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={<Pencil className="size-3.5" />}
                  disabled={!detail.data}
                  onClick={() => onEdit?.(notice)}
                >
                  编辑
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-danger hover:bg-danger-soft hover:text-danger"
                  leftIcon={<Trash2 className="size-3.5" />}
                  onClick={() => onDelete?.(notice)}
                >
                  删除
                </Button>
              </>
            ) : null}
          </div>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </div>
      }
    >
      {detail.isError ? (
        <div className="space-y-3">
          <p className="text-[13px] text-danger">{errorMessage(detail.error)}</p>
          <Button variant="outline" size="sm" onClick={() => void detail.refetch()}>
            重试
          </Button>
        </div>
      ) : detail.isLoading && !notice ? (
        <div className="space-y-3">
          <Skeleton className="h-4 w-24" />
          <SkeletonText lines={6} />
        </div>
      ) : notice ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {notice.pinned ? (
              <Badge tone="warning">
                <Pin className="size-3" aria-hidden />
                置顶
              </Badge>
            ) : null}
            <Badge tone={meta.tone} dot={notice.category === 'urgent'}>
              {meta.label}
            </Badge>
            {expired ? <Badge tone="outline">已过期</Badge> : null}
            {notice.expiresAt && !expired ? (
              <span className="text-[11px] text-fg-subtle">
                至 {formatDateTimeFull(notice.expiresAt)} 有效
              </span>
            ) : null}
          </div>

          <article className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-fg">
            {notice.content || notice.excerpt || '（这条通知没有正文）'}
          </article>

          {notice.attachments.length > 0 ? (
            <section className="space-y-2">
              <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
                <Paperclip className="size-3.5 text-fg-muted" aria-hidden />
                附件（{notice.attachments.length}）
              </h3>
              <ul className="space-y-1.5">
                {notice.attachments.map((attachment) => (
                  <li key={attachment.path}>
                    <button
                      type="button"
                      onClick={() => void download(attachment)}
                      disabled={downloading !== null}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-[10px] border border-border bg-surface-2 px-3 py-2.5 text-left transition-colors',
                        'hover:border-brand/35 hover:bg-surface-hover disabled:opacity-60',
                        'min-h-11',
                      )}
                    >
                      <Download className="size-4 shrink-0 text-fg-muted" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-fg">
                        {attachment.name}
                      </span>
                      <span className="shrink-0 text-[11px] text-fg-subtle">
                        {downloading === attachment.path ? '下载中…' : '下载'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {canManage ? (
            <section className="space-y-2 rounded-card border border-border bg-surface-2 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
                  <Users className="size-3.5 text-fg-muted" aria-hidden />
                  已读情况
                </h3>
                <span className="text-[12px] tabular-nums text-fg-muted">
                  {readCount} / {readTotal || '—'}
                </span>
              </div>
              <Progress
                value={readCount}
                max={readTotal > 0 ? readTotal : 1}
                size="sm"
                tone={readTotal > 0 && readCount >= readTotal ? 'success' : 'brand'}
              />
              {reads.isError ? (
                <p className="text-[12px] text-danger">{errorMessage(reads.error)}</p>
              ) : reads.isLoading ? (
                <Skeleton className="h-3 w-2/3" />
              ) : (
                <div className="space-y-2 pt-1">
                  <PersonGroup title="未读" people={reads.data?.unread ?? []} tone="warning" />
                  <PersonGroup title="已读" people={reads.data?.read ?? []} tone="success" />
                </div>
              )}
            </section>
          ) : null}

          <p className="text-[11px] text-fg-subtle">
            发布于 {formatRelative(notice.publishedAt ?? notice.createdAt)}
            {notice.updatedAt && notice.updatedAt !== notice.createdAt
              ? ` · 更新于 ${formatRelative(notice.updatedAt)}`
              : ''}
          </p>
        </div>
      ) : (
        <EmptyState title="通知不存在" description="它可能已被删除，或你没有查看权限。" size="sm" />
      )}
    </Sheet>
  );
}

function PersonGroup({
  title,
  people,
  tone,
}: {
  title: string;
  people: { sno: string; name: string }[];
  tone: 'warning' | 'success';
}) {
  return (
    <div>
      <p className="mb-1 flex items-center gap-1.5 text-[12px] text-fg-muted">
        <Badge tone={tone} size="sm">
          {title} {people.length}
        </Badge>
      </p>
      {people.length === 0 ? (
        <p className="text-[12px] text-fg-subtle">暂无</p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {people.map((person) => (
            <span
              key={person.sno}
              className="rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-fg-muted"
            >
              {person.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
