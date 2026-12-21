import { CheckCircle2, ClipboardList, Pencil, Trash2, UserMinus, UserPlus, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import type { ActivityRow } from '@/features/checkin/types';
import { activeMine, resolveGroupAction } from './board';
import { MODE_META, REG_STATUS_META, percent } from './meta';
import type { GroupRow } from './types';

export interface GroupCardProps {
  group: GroupRow;
  activity: Pick<ActivityRow, 'status' | 'endAt'>;
  canManage: boolean;
  /** 活动级组别上限 */
  limits?: { maxGroups: number; myActiveCount: number };
  onRegister?: () => void;
  onCancel?: (registrationId: string) => void;
  registering?: boolean;
  cancelling?: boolean;
  onOpenDetail?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  deleting?: boolean;
}

export function GroupCard({
  group,
  activity,
  canManage,
  limits,
  onRegister,
  onCancel,
  registering,
  cancelling,
  onOpenDetail,
  onEdit,
  onDelete,
  deleting,
}: GroupCardProps) {
  const mode = MODE_META[group.mode] ?? { label: group.mode, short: group.mode, desc: '' };
  const mine = activeMine(group);
  const mineMeta = mine ? REG_STATUS_META[mine.status] : null;
  const action = resolveGroupAction(group, activity, limits);
  const fillRate = percent(group.confirmed, group.capacity);

  return (
    <Card
      className={
        mine
          ? 'flex h-full flex-col gap-3 border-brand/40 bg-brand/[0.02]'
          : 'flex h-full flex-col gap-3'
      }
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="truncate text-[15px] font-semibold text-fg">{group.name}</h3>
            <Badge tone="outline">{mode.short}</Badge>
            {group.over > 0 ? <Badge tone="warning">超额 {group.over}</Badge> : null}
          </div>
          <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-fg-muted">
            {group.description || mode.desc}
          </p>
        </div>
        {mineMeta ? (
          <Badge tone={mineMeta.tone} dot className="shrink-0">
            {mineMeta.label}
            {mine?.status === 'waitlist' && mine.waitSeq ? ` #${mine.waitSeq}` : ''}
          </Badge>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[12px]">
          <span className="flex items-center gap-1 text-fg-muted">
            <Users className="size-3.5" aria-hidden />
            已确认
          </span>
          <span className="tabular-nums text-fg-muted">
            <strong className="font-medium text-fg">{group.confirmed}</strong> / {group.capacity}
            {` · 剩余 ${group.remaining}`}
          </span>
        </div>
        <Progress
          value={group.confirmed}
          max={group.capacity > 0 ? group.capacity : 1}
          size="sm"
          tone={group.over > 0 ? 'warning' : fillRate >= 100 ? 'danger' : 'brand'}
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-fg-subtle">
          {group.waitlist > 0 ? <span>候补 {group.waitlist} 人</span> : null}
          {group.pending > 0 ? <span className="text-brand">待审核 {group.pending} 人</span> : null}
          {group.perUserLimit > 1 ? <span>每人限 {group.perUserLimit} 次</span> : null}
          {group.mutexPeers.length > 0 ? (
            <span className="text-warning">与「{group.mutexPeers.join('」「')}」互斥</span>
          ) : null}
        </div>
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        {mine && onCancel ? (
          <div className="flex flex-1 items-center gap-2">
            <span className="inline-flex items-center gap-1 text-[12px] font-medium text-success">
              <CheckCircle2 className="size-3.5" />
              {mine.status === 'confirmed'
                ? '已占名额'
                : mine.status === 'waitlist'
                  ? `候补第 ${mine.waitSeq ?? '?'} 位`
                  : '等待审核'}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="ml-auto h-9 text-danger hover:border-danger/40 hover:text-danger"
              leftIcon={<UserMinus className="size-3.5" />}
              loading={cancelling}
              onClick={() => onCancel(mine.id)}
            >
              取消报名
            </Button>
          </div>
        ) : onRegister ? (
          <Button
            className="h-10 flex-1 sm:h-9"
            variant={action.kind === 'waitlist' ? 'outline' : 'primary'}
            leftIcon={<UserPlus className="size-4" />}
            disabled={action.disabled}
            loading={registering}
            onClick={onRegister}
          >
            {action.label}
          </Button>
        ) : null}

        {canManage && onOpenDetail ? (
          <Button
            variant="outline"
            className="h-10 sm:h-9"
            leftIcon={<ClipboardList className="size-4" />}
            onClick={onOpenDetail}
          >
            明细{group.pending > 0 ? ` (${group.pending}待审)` : ''}
          </Button>
        ) : null}

        {canManage && onEdit ? (
          <Button
            variant="ghost"
            className="h-10 w-10 px-0 sm:h-9 sm:w-9"
            aria-label={`编辑组别 ${group.name}`}
            title="编辑组别"
            leftIcon={<Pencil className="size-4" />}
            onClick={onEdit}
          />
        ) : null}

        {canManage && onDelete ? (
          <Button
            variant="ghost"
            className="h-10 w-10 px-0 text-danger hover:text-danger sm:h-9 sm:w-9"
            aria-label={`删除组别 ${group.name}`}
            title="删除组别"
            leftIcon={<Trash2 className="size-4" />}
            loading={deleting}
            onClick={onDelete}
          />
        ) : null}
      </div>
    </Card>
  );
}
