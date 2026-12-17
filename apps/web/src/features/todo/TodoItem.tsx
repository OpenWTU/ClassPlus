import { Check, Clock, Pencil, Trash2, User, Users } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/cn';
import { dueHint, formatDue, formatDateTime, priorityMeta, statusMeta } from './meta';
import type { TodoRow } from './types';

export interface TodoItemProps {
  todo: TodoRow;
  /** 勾选框可用（指派对象 / 创建者；全班待办任何成员可完成） */
  canToggle: boolean;
  canDelete: boolean;
  /** 编辑入口（创建者 / 班长；已取消的待办后端会拒，这里也不给入口） */
  canEdit: boolean;
  /** 正在提交这一行（禁用勾选框，避免连点） */
  pending: boolean;
  onToggle: (todo: TodoRow) => void;
  onDelete: (todo: TodoRow) => void;
  onEdit: (todo: TodoRow) => void;
}

/**
 * 待办行：勾选框（点击即完成/重开）+ 标题 + 截止时间（逾期红）+ 优先级 + 指派对象。
 * 勾选框触控区 44×44；行高自适应，移动端优先。
 */
export function TodoItem({
  todo,
  canToggle,
  canDelete,
  canEdit,
  pending,
  onToggle,
  onDelete,
  onEdit,
}: TodoItemProps) {
  const done = todo.status === 'done';
  const cancelled = todo.status === 'cancelled';
  const priority = priorityMeta(todo.priority);
  const overdue = todo.overdue && !done && !cancelled;
  const hint = done ? null : dueHint(overdue, todo.dueAt);
  const isClassTodo = todo.kind === 'class';

  return (
    <li
      className={cn(
        'flex items-start gap-2 px-3 py-2.5 transition-colors',
        done && 'bg-surface-2/60',
        cancelled && 'opacity-60',
      )}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={done ? `把「${todo.title}」重新打开` : `完成「${todo.title}」`}
        disabled={!canToggle || pending || cancelled}
        onClick={() => onToggle(todo)}
        className={cn(
          'flex size-11 shrink-0 items-center justify-center rounded-[10px] transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/45',
          'disabled:cursor-not-allowed disabled:opacity-50',
        )}
      >
        <span
          className={cn(
            'flex size-5 items-center justify-center rounded-[6px] border transition-all',
            done
              ? 'border-success bg-success text-white'
              : overdue
                ? 'border-danger bg-surface'
                : 'border-border-strong bg-surface',
            pending && 'animate-pulse',
          )}
          aria-hidden
        >
          {done ? <Check className="size-3.5" strokeWidth={3} /> : null}
        </span>
      </button>

      <div className="min-w-0 flex-1 py-1">
        <div className="flex items-start justify-between gap-2">
          <p
            className={cn(
              'min-w-0 flex-1 break-words text-[13px] font-medium leading-snug',
              done || cancelled ? 'text-fg-muted line-through' : 'text-fg',
            )}
          >
            {todo.title}
          </p>
          <div className="flex shrink-0 items-center gap-1">
            {!done && !cancelled && todo.priority === 3 ? (
              <Badge tone="danger">{priority.label}</Badge>
            ) : !done && !cancelled && todo.priority === 1 ? (
              <Badge tone="outline">{priority.label}</Badge>
            ) : null}
            {done ? <Badge tone="success">已完成</Badge> : null}
            {cancelled ? <Badge tone="neutral">已取消</Badge> : null}
          </div>
        </div>

        {todo.description ? (
          <p className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-fg-muted">
            {todo.description}
          </p>
        ) : null}

        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
          <span
            className={cn(
              'inline-flex items-center gap-1',
              overdue ? 'font-medium text-danger' : 'text-fg-subtle',
            )}
          >
            <Clock className="size-3" aria-hidden />
            {formatDue(todo.dueAt)}
            {hint ? <span className="text-[10px]">（{hint}）</span> : null}
          </span>

          <span className="inline-flex items-center gap-1 text-fg-subtle">
            {isClassTodo ? <Users className="size-3" aria-hidden /> : <User className="size-3" aria-hidden />}
            {todo.assigneeName
              ? todo.assigneeName
              : isClassTodo
                ? '全班'
                : (todo.assigneeSno ?? '我')}
          </span>

          {todo.createdByName && todo.createdBySno !== todo.assigneeSno ? (
            <span className="text-fg-subtle">由 {todo.createdByName} 指派</span>
          ) : null}

          {done && todo.doneAt ? (
            <span className="text-fg-subtle">{formatDateTime(todo.doneAt)} 完成</span>
          ) : null}
        </div>
      </div>

      {canEdit || canDelete ? (
        <div className="flex shrink-0 items-center">
          {canEdit ? (
            <button
              type="button"
              onClick={() => onEdit(todo)}
              aria-label={`编辑「${todo.title}」`}
              title="编辑标题 / 截止时间 / 优先级"
              className="flex size-11 items-center justify-center rounded-[10px] text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/45"
            >
              <Pencil className="size-4" />
            </button>
          ) : null}
          {canDelete ? (
            <button
              type="button"
              onClick={() => onDelete(todo)}
              aria-label={`删除「${todo.title}」`}
              className="flex size-11 items-center justify-center rounded-[10px] text-fg-subtle transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/45"
            >
              <Trash2 className="size-4" />
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** 行内小徽章：状态（列表顶部筛选时用不到，保留给将来的分组标题） */
export function TodoStatusBadge({ status }: { status: string }) {
  const meta = statusMeta(status);
  return <Badge tone={meta.tone}>{meta.label}</Badge>;
}
