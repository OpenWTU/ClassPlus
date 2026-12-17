import { ClipboardList, Pencil, Trash2, UserPlus, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { MODE_META, REG_STATUS_META, percent } from './meta';
import type { GroupRow } from './types';

export interface GroupCardProps {
  group: GroupRow;
  canManage: boolean;
  /** 当前活动是否处于开放状态；班委自助报名同样受活动状态限制 */
  activityOpen?: boolean;
  /** 活动级组别上限（与看板 BoardEntry.limits 同口径） */
  limits?: { maxGroups: number; myActiveCount: number };
  onRegister: () => void;
  registering: boolean;
  onOpenDetail: () => void;
  /** 班委：打开编辑对话框 */
  onEdit?: () => void;
  /** 班委：删除组别（父级负责二次确认） */
  onDelete?: () => void;
  /** 正在删除该组（禁用按钮防连点） */
  deleting?: boolean;
}

/**
 * 「我现在能不能点」的唯一判定点。
 *
 * 顺序和 `board.ts` 的 `groupAction` 保持一致 —— 两处文案不同没关系，
 * **判定条件**必须一样，否则看板和卡片会出现一个能点一个不能。
 */
function buttonState(
  group: GroupRow,
  activityOpen: boolean,
  limits?: { maxGroups: number; myActiveCount: number },
) {
  const mine = group.mine;
  if (mine?.status === 'confirmed') return { label: '已报名', disabled: true };
  if (mine?.status === 'waitlist') {
    return { label: mine.waitSeq ? `候补中 #${mine.waitSeq}` : '候补中', disabled: true };
  }
  if (mine?.status === 'pending') return { label: '待审核', disabled: true };
  /*
    M5 只能带 `sno` 走代报（后端 proxy 分支）。这里的按钮是不带 sno 的
    自助报名，班委点了同样会被 `m5_admin_only` 拒掉，所以一律禁用，
    真要代报从「报名明细」里填学号。
  */
  if (group.mode === 'M5') return { label: '仅班委代报', disabled: true };
  if (!activityOpen) return { label: '报名未开放', disabled: true };
  /*
    互斥：我已经报了同 mutexKey 的另一个组别。
    迁移时这条判定丢了，卡片显示可点的「报名」，点下去才 409。
  */
  if (group.mutexBlockedBy) {
    return { label: `已报「${group.mutexBlockedBy}」，互斥`, disabled: true };
  }
  if (limits && limits.maxGroups > 0 && limits.myActiveCount >= limits.maxGroups) {
    return { label: `已报满 ${limits.maxGroups} 个组别`, disabled: true };
  }
  /*
    满员口径按模式分，不能只看 M1：
      · M2 且允许候补 → 可点（会进候补）
      · 其余满员       → 禁用
    旧实现只判了 M1，于是 M2/M3/M4 满员后按钮仍可点。
  */
  /*
    M3 / M4 不看 capacity：提交只落 pending，满不满在审核那一刻才判。
    这条要排在 `full` 之前，否则审核制会被压成先到先得（见 board.ts 同款注释）。
  */
  if (group.mode === 'M3' || group.mode === 'M4') return { label: '报名 · 待审核', disabled: false };
  /* capacity=0 就是 0 个名额（后端按 confirmed >= capacity 判定），不是不限名额 */
  const full = group.remaining <= 0;
  if (full && group.mode === 'M2' && group.allowWaitlist) {
    return { label: `报名 · 候补 #${group.waitlist + 1}`, disabled: false };
  }
  if (full) return { label: '名额已满', disabled: true };
  return { label: '报名', disabled: false };
}

export function GroupCard({
  group,
  canManage,
  activityOpen = true,
  limits,
  onRegister,
  registering,
  onOpenDetail,
  onEdit,
  onDelete,
  deleting,
}: GroupCardProps) {
  const mode = MODE_META[group.mode] ?? { label: group.mode, desc: '' };
  const mineMeta = group.mine ? REG_STATUS_META[group.mine.status] : null;
  const state = buttonState(group, activityOpen, limits);
  const fillRate = percent(group.confirmed, group.capacity);

  return (
    <Card className="flex h-full flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="truncate text-[15px] font-semibold text-fg">{group.name}</h3>
            <Badge tone="outline">{mode.label}</Badge>
            {group.over > 0 ? <Badge tone="warning">超额 {group.over}</Badge> : null}
          </div>
          <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-fg-muted">
            {group.description || mode.desc}
          </p>
        </div>
        {mineMeta ? (
          <Badge tone={mineMeta.tone} dot>
            {mineMeta.label}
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
            {group.confirmed} / {group.capacity}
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
          <span>候补 {group.waitlist} 人</span>
          {group.pending > 0 ? <span>待审核 {group.pending} 人</span> : null}
          <span>{group.perUserLimit > 1 ? `每人限 ${group.perUserLimit} 次` : '每人限 1 次'}</span>
          {/*
            旧报名站显示「与「A」「B」互斥」。迁移后把内部字段
            `mutexKey` 直接印在界面上（`互斥键 time_slot_1`），学生看不懂。
          */}
          {group.mutexPeers.length > 0 ? (
            <span className="text-warning">
              与「{group.mutexPeers.join('」「')}」互斥
            </span>
          ) : null}
        </div>
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2">
        <Button
          className="h-11 flex-1 sm:h-9"
          leftIcon={<UserPlus className="size-4" />}
          disabled={state.disabled}
          loading={registering}
          onClick={onRegister}
        >
          {state.label}
        </Button>
        {canManage ? (
          <Button
            variant="outline"
            className="h-11 sm:h-9"
            leftIcon={<ClipboardList className="size-4" />}
            onClick={onOpenDetail}
          >
            报名明细
          </Button>
        ) : null}
        {/*
          编辑/删除只给班委，且做成图标按钮：
          卡片底部已经被「报名」「报名明细」占满，再加两个文字按钮会在
          移动端挤成两行。标题要留在 aria-label 里，别只靠图标。
        */}
        {canManage && onEdit ? (
          <Button
            variant="ghost"
            className="h-11 w-11 sm:h-9 sm:w-9"
            aria-label={`编辑组别 ${group.name}`}
            title="编辑组别"
            leftIcon={<Pencil className="size-4" />}
            onClick={onEdit}
          />
        ) : null}
        {canManage && onDelete ? (
          <Button
            variant="ghost"
            className="h-11 w-11 text-danger hover:text-danger sm:h-9 sm:w-9"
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
