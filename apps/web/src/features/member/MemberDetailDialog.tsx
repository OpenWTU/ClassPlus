import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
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
  const detailQuery = useQuery({
    queryKey: ['identity', 'person', sno],
    queryFn: () => api.get<PersonDetail>(`/identity/persons/${sno}`),
    enabled: open && Boolean(sno),
  });

  const person = detailQuery.data;
  const extras = Object.entries(person?.extras ?? {});

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={person ? person.name : '成员详情'}
      description={person ? `${person.sno}${person.phone ? ` · ${person.phone}` : ''}` : undefined}
      footer={null}
    >
      {detailQuery.isLoading ? (
        <p className="py-6 text-center text-[13px] text-fg-muted">读取中…</p>
      ) : detailQuery.isError ? (
        <p className="py-6 text-center text-[13px] text-danger">{errorMessage(detailQuery.error)}</p>
      ) : !person ? null : (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="性别" value={genderLabel(person.gender)} />
            <Field label="邮箱" value={person.email ?? '未填'} />
            <Field label="状态" value={STATUS_LABEL[person.status] ?? person.status} />
            <Field label="加入时间" value={new Date(person.createdAt).toLocaleDateString('zh-CN')} />
          </div>

          <div>
            <p className="mb-1.5 text-[12px] font-medium text-fg-subtle">组织归属</p>
            {person.memberships.length === 0 ? (
              <p className="text-[12px] text-fg-subtle">没有组织归属记录。</p>
            ) : (
              <div className="space-y-1">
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
                    <p className="truncate text-[12px] text-fg">{v ?? '—'}</p>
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

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[8px] border border-border bg-surface-2/50 px-2.5 py-1.5">
      <p className="text-[11px] text-fg-subtle">{label}</p>
      <p className="truncate text-[12px] text-fg">{value}</p>
    </div>
  );
}
