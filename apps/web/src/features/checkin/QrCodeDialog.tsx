import { useQuery } from '@tanstack/react-query';
import { CircleAlert, RefreshCw, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { caps } from '@/lib/capability';
import { checkinApi } from './api';
import { checkinKeys } from './keys';
import { formatTimeOfDay } from './meta';

/**
 * 二维码自动轮换周期。
 *
 * 旧站大屏码就是 30s 换一次，截图转发最多只能拖 30 秒；我们原来一次签 30 分钟，
 * 谁截图都能转发。这里每次轮换重新调 `GET /activities/:id/qrcode`，
 * 服务端会新签一个 token（并顺手清掉已过期的旧 challenge），前端只留最新一张。
 */
const ROTATE_INTERVAL_MS = 30_000;

/** 小小的换码倒计时环（纯 SVG，不引动画库；复用设计 token） */
function RotateRing({ remainingMs, windowMs }: { remainingMs: number; windowMs: number }) {
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const ratio = Math.max(0, Math.min(1, remainingMs / windowMs));
  return (
    <svg viewBox="0 0 24 24" className="size-4 -rotate-90" aria-hidden>
      <circle cx="12" cy="12" r={radius} fill="none" strokeWidth={3} style={{ stroke: 'var(--cp-border)' }} />
      <circle
        cx="12"
        cy="12"
        r={radius}
        fill="none"
        strokeWidth={3}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - ratio)}
        style={{ stroke: 'var(--cp-brand)', transition: 'stroke-dashoffset 240ms linear' }}
      />
    </svg>
  );
}

export interface QrCodeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activityId: string;
  activityTitle: string;
}

/**
 * 投屏二维码。
 *
 * - SVG 由后端 `qrcode` 库直出，前端只负责 `dangerouslySetInnerHTML`；
 * - 二维码必须落在白底上才能被扫（暗色模式下尤其明显），这是唯一一处写死颜色的地方；
 * - 每次打开都重新签发（`staleTime/gcTime = 0`），token 是限次 + 过期的；
 * - 倒计时到 0 后禁用展示并提示重新生成（后端 `token_expired` 才是最终裁决）。
 */

/** 净化后端返回的二维码 SVG，防御潜在脚本、事件属性或外链注入 */
function sanitizeSvg(raw: string): string {
  const trimmed = raw.trim();
  if (!/^<svg[\s>]/i.test(trimmed)) return '';
  return trimmed
    .replace(/<(script|foreignObject|iframe|object|embed)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|foreignObject|iframe|object|embed)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|xlink:href)\s*=\s*["']\s*javascript:[^"']*["']/gi, '');
}

export function QrCodeDialog({
  open,
  onOpenChange,
  activityId,
  activityTitle,
}: QrCodeDialogProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return;
    caps.display.setBrightness(1);
    return () => {
      caps.display.setBrightness(-1);
    };
  }, [open]);

  const qrQuery = useQuery({
    queryKey: checkinKeys.qrcode(activityId),
    queryFn: () => checkinApi.qrcode(activityId),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    retry: 0,
    refetchOnMount: 'always',
    // 打开期间每 30s 自动换码；关闭弹窗（enabled=false）即停，标签页不可见也不轮换
    refetchInterval: open ? ROTATE_INTERVAL_MS : false,
    refetchIntervalInBackground: false,
  });


  const expiresAt = useMemo(() => {
    const raw = qrQuery.data?.expiresAt;
    return raw ? new Date(raw).getTime() : 0;
  }, [qrQuery.data?.expiresAt]);

  /** 下一次换码的时刻：以「最近一次成功取到二维码」为锚点 */
  const rotateAt = useMemo(
    () => (qrQuery.dataUpdatedAt ? qrQuery.dataUpdatedAt + ROTATE_INTERVAL_MS : 0),
    [qrQuery.dataUpdatedAt],
  );

  // 弹窗打开期间每秒走一格（换码倒计时 + 过期判定共用这一个 tick）
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  const remainingMs = Math.max(0, expiresAt - now);
  const expired = Boolean(expiresAt) && remainingMs <= 0;
  const rotateRemainingMs = rotateAt ? Math.max(0, rotateAt - now) : ROTATE_INTERVAL_MS;
  /** 正在换码：保留旧二维码继续投屏，只用文案体现「换码中」（不闪白） */
  const rotating = qrQuery.isFetching && Boolean(qrQuery.data);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="投屏二维码"
      description={activityTitle}
      size="md"
      footer={
        <>
          <Button
            variant="outline"
            leftIcon={<RefreshCw className="size-4" />}
            onClick={() => void qrQuery.refetch()}
            // 自动轮换时不把按钮打成 loading，避免每 30s 闪一下
            loading={qrQuery.isLoading}
          >
            重新生成
          </Button>
          <Button onClick={() => onOpenChange(false)}>关闭</Button>
        </>
      }
    >
      <div className="space-y-4">
        {qrQuery.isError ? (
          <div className="flex flex-col items-center gap-2 rounded-card border border-danger/40 bg-danger-soft px-3 py-8 text-center">
            <CircleAlert className="size-5 text-danger" aria-hidden />
            <p className="text-[13px] font-medium text-fg">二维码生成失败</p>
            <p className="text-[12px] text-fg-muted">{errorMessage(qrQuery.error)}</p>
            <Button variant="outline" size="sm" onClick={() => void qrQuery.refetch()}>
              重试
            </Button>
          </div>
        ) : qrQuery.isLoading || !qrQuery.data ? (
          <div className="space-y-2">
            <Skeleton className="mx-auto aspect-square w-full max-w-[260px] rounded-card" />
            <Skeleton className="mx-auto h-4 w-32" />
          </div>
        ) : (
          <>
            <div className="relative mx-auto w-full max-w-[280px]">
              <div
                // 二维码必须白底黑码（暗色模式下不能跟 surface token 走）；
                // 后端 SVG 带固定 width/height，这里强制等比缩放到容器宽度
                className="rounded-card bg-white p-3 shadow-card [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
                // 后端直出的 SVG 字符串，无需再经 DOM 解析
                dangerouslySetInnerHTML={{ __html: sanitizeSvg(qrQuery.data.svg) }}
              />
              {expired ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-card bg-black/55 text-center text-white">
                  <p className="text-[13px] font-medium">二维码已过期</p>
                  <Button
                    size="sm"
                    variant="secondary"
                    leftIcon={<RefreshCw className="size-3.5" />}
                    onClick={() => void qrQuery.refetch()}
                  >
                    重新生成
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2 text-[12px] text-fg-muted">
              <Badge tone={expired ? 'danger' : 'success'}>
                {expired ? (
                  '已过期'
                ) : (
                  <>
                    <RotateRing
                      remainingMs={rotating ? ROTATE_INTERVAL_MS : rotateRemainingMs}
                      windowMs={ROTATE_INTERVAL_MS}
                    />
                    {rotating
                      ? '正在换码…'
                      : `下次换码 ${Math.ceil(rotateRemainingMs / 1000)}s`}
                  </>
                )}
              </Badge>
              <Badge tone="outline">
                <Users className="size-3" aria-hidden />
                限 {qrQuery.data.maxUses} 人次
              </Badge>
              <span className="text-fg-subtle">
                有效至 {formatTimeOfDay(qrQuery.data.expiresAt)}
              </span>
            </div>

            <p className="text-center text-[11px] leading-relaxed text-fg-subtle">
              二维码每 30 秒自动换新（截图转发最多拖 30 秒）；学生扫码后自动提交，限次使用。
            </p>
          </>
        )}
      </div>
    </Dialog>
  );
}
