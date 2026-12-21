import { useQuery } from '@tanstack/react-query';
import { CalendarPlus, Check, Copy, ExternalLink, Share2 } from 'lucide-react';
import { useState } from 'react';
import { Button, Dialog, InlineNotice, Skeleton, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { caps } from '@/lib/capability';

export interface IcsSubscribeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  className?: string;
}

interface IcsLinkResponse {
  classCode: string;
  token: string;
  path: string;
}

/**
 * 课表日历订阅弹窗（RFC 5545 .ics）。
 *
 * 复用后端签发的只读 HMAC 链接，支持 Apple 日历一键 webcal 订阅、
 * Google Calendar / Outlook URL 订阅与原生一键分享到班级群。
 */
export function IcsSubscribeDialog({
  open,
  onOpenChange,
  classCode,
  className,
}: IcsSubscribeDialogProps) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  const linkQuery = useQuery({
    queryKey: ['timetable', 'ics-link', classCode],
    queryFn: () =>
      api.get<IcsLinkResponse>('/timetable/ics-link', {
        query: { classCode: classCode ?? undefined },
      }),
    enabled: open && Boolean(classCode),
    staleTime: 5 * 60_000,
  });

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const httpsUrl = linkQuery.data ? `${origin}${linkQuery.data.path}` : '';
  const webcalUrl = httpsUrl.replace(/^https?:\/\//i, 'webcal://');

  async function handleCopy() {
    if (!httpsUrl) return;
    try {
      await navigator.clipboard.writeText(httpsUrl);
      setCopied(true);
      toast.success('已复制 .ics 订阅链接');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('复制失败，请手动选中上方链接复制');
    }
  }

  async function handleShare() {
    if (!httpsUrl) return;
    const title = `${className || classCode || '班级'} 课表日历订阅`;
    const res = await caps.share.text(
      title,
      `将以下链接添加到系统日历（Apple 日历 / Google Calendar / Outlook），即可自动同步整学期课表与调课：`,
      httpsUrl,
    );
    if (res.ok && res.message) {
      toast.success(res.message);
    } else if (!res.ok && res.message && res.message !== '已取消分享') {
      toast.error(res.message);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="日历订阅 (.ics)"
      description="订阅后，系统日历会自动同步本班整学期课表、单双周及调课变动，并在课前 15 分钟提醒。"
    >
      <div className="space-y-4">
        {linkQuery.isPending ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-8 w-2/3" />
          </div>
        ) : linkQuery.isError ? (
          <InlineNotice tone="danger" title="获取订阅链接失败">
            {errorMessage(linkQuery.error, '请稍后重试')}
          </InlineNotice>
        ) : (
          <>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--cp-text-muted)]">
                标准 HTTPS 订阅地址（只读）
              </label>
              <div className="rounded-lg border border-[var(--cp-border)] bg-[var(--cp-bg-subtle)] p-2.5 font-mono text-xs break-all select-all">
                {httpsUrl}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                leftIcon={copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                onClick={handleCopy}
              >
                {copied ? '已复制链接' : '复制订阅链接'}
              </Button>
              {webcalUrl ? (
                <a
                  href={webcalUrl}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--cp-border)] bg-[var(--cp-surface)] px-3 text-xs font-medium hover:bg-[var(--cp-bg-subtle)]"
                >
                  <CalendarPlus className="size-3.5" />
                  Apple 日历一键订阅
                </a>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                leftIcon={<Share2 className="size-3.5" />}
                onClick={handleShare}
              >
                分享到班级群
              </Button>
              {httpsUrl ? (
                <a
                  href={httpsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-[var(--cp-text-muted)] hover:text-[var(--cp-text)]"
                >
                  <ExternalLink className="size-3.5" />
                  下载 .ics
                </a>
              ) : null}
            </div>

            <div className="rounded-lg border border-[var(--cp-border)] bg-[var(--cp-surface)] p-3 text-xs text-[var(--cp-text-muted)] space-y-1">
              <p className="font-medium text-[var(--cp-text)]">常见日历导入指引</p>
              <p>· iPhone / Mac：点击「Apple 日历一键订阅」，或 日历 → 添加订阅日历 → 粘贴链接。</p>
              <p>· Google Calendar：网页端「其他日历」→「通过网址添加」→ 粘贴上方 HTTPS 链接。</p>
              <p>· Outlook / 华为 / 小米日历：选择「从网络订阅日历」，粘贴链接即可定时刷新。</p>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
