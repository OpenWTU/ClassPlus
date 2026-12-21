import { useQuery } from '@tanstack/react-query';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { InlineNotice } from '@/components/ui';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { STATUS_LABEL, dutyLabel, genderLabel, roleLabel, type PersonDetail } from './types';

/**
 * 成员详情（只读）。
 *
 * 之前 `GET /identity/persons/:sno` 没有任何前端入口，连带 `extras`（自定义扩展字段）
 * 这项能力一直悬空 —— 库里存着值，界面上永远看不到。这个弹窗把它接上，
 * 同时把组织归属（班级/学院、角色、任职区间）一次列清楚。
 */
export function MemberDetailDialog({
  open,
  onOpenChange,
  sno,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sno: string | null;
}) {
  const toast = useToast();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ['identity', 'person', sno],
    queryFn: () => api.get<PersonDetail>(`/identity/persons/${sno}`),
    enabled: open && Boolean(sno),
  });

  const person = detailQuery.data;
  const extras = Object.entries(person?.extras ?? {});

  async function copyField(key: string, label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success(`已复制${label}`);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={person ? person.name : '成员详情'}
      description={person ? `${person.sno}${person.phone ? ` · ${person.phone}` : ''}` : undefined}
      footer={
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          关闭
        </Button>
      }
    >
      {detailQuery.isLoading ? (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full rounded-[8px]" />
            ))}
          </div>
          <div className="space-y-2">
            <Skeleton className="h-4 w-20 rounded" />
            <Skeleton className="h-10 w-full rounded-[8px]" />
            <Skeleton className="h-10 w-full rounded-[8px]" />
          </div>
        </div>
      ) : detailQuery.isError ? (
        <InlineNotice
          tone="danger"
          title="读取成员详情失败"
          action={
            <Button
              size="sm"
              variant="outline"
              leftIcon={<RefreshCw className="size-3.5" />}
              onClick={() => void detailQuery.refetch()}
            >
              重试
            </Button>
          }
        >
          {errorMessage(detailQuery.error)}
        </InlineNotice>
      ) : !person ? null : (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field
              label="学号"
              value={person.sno}
              mono
              copied={copiedKey === 'sno'}
              onCopy={() => void copyField('sno', '学号', person.sno)}
            />
            <Field
              label="手机号"
              value={person.phone ?? '未填'}
              mono={Boolean(person.phone)}
              copied={copiedKey === 'phone'}
              onCopy={person.phone ? () => void copyField('phone', '手机号', person.phone!) : undefined}
            />
            <Field
              label="邮箱"
              value={person.email ?? '未填'}
              copied={copiedKey === 'email'}
              onCopy={person.email ? () => void copyField('email', '邮箱', person.email!) : undefined}
            />
            <Field label="性别" value={genderLabel(person.gender)} />
            <Field label="状态" value={STATUS_LABEL[person.status] ?? person.status} />
            <Field label="加入时间" value={new Date(person.createdAt).toLocaleDateString('zh-CN')} />
          </div>

          <div>
            <p className="mb-1.5 text-[12px] font-medium text-fg-subtle">
              组织归属（{person.memberships.length}）
            </p>
            {person.memberships.length === 0 ? (
              <p className="text-[12px] text-fg-subtle">没有组织归属记录。</p>
            ) : (
              <div className="space-y-1.5">
                {person.memberships.map((m) => (
                  <div
                    key={m.id}
                    className="flex flex-wrap items-center gap-2 rounded-[8px] border border-border bg-surface-2/50 px-2.5 py-1.5 text-[12px]"
                  >
                    <span className="font-medium text-fg">{m.orgName}</span>
                    <Badge tone={m.status === 'active' ? 'success' : 'neutral'} size="sm">
                      {roleLabel(m.role)}
                    </Badge>
                    {m.duty ? <span className="text-fg-muted">{dutyLabel(m.duty)}</span> : null}
                    <span className="ml-auto tabular-nums text-fg-subtle">
                      {new Date(m.effectiveFrom).toLocaleDateString('zh-CN')}
                      {m.effectiveTo ? ` — ${new Date(m.effectiveTo).toLocaleDateString('zh-CN')}` : ' 起'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {extras.length > 0 ? (
            <div>
              <p className="mb-1.5 text-[12px] font-medium text-fg-subtle">扩展信息</p>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {extras.map(([k, v]) => (
                  <div key={k} className="rounded-[8px] border border-border bg-surface-2/50 px-2.5 py-1.5">
                    <p className="text-[11px] text-fg-subtle">{k}</p>
                    <p className="break-all text-[12px] text-fg">{v ?? '—'}</p>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function Field({
  label,
  value,
  mono,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  mono?: boolean;
  copied?: boolean;
  onCopy?: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-[8px] border border-border bg-surface-2/50 px-2.5 py-1.5">
      <div className="min-w-0">
        <p className="text-[11px] text-fg-subtle">{label}</p>
        <p className={`truncate text-[12px] text-fg ${mono ? 'font-mono tabular-nums' : ''}`}>{value}</p>
      </div>
      {onCopy ? (
        <button
          type="button"
          onClick={onCopy}
          aria-label={`复制${label}`}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
        </button>
      ) : null}
    </div>
  );
}
