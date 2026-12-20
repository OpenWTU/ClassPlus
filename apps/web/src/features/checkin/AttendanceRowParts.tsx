import { ChevronDown } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui/badge';
import type { BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { riskMeta, sharedDeviceText } from './riskMeta';
import { REVIEW_META, formatDateTime, formatTimeOfDay } from './meta';
import type { AttendanceRow, ReviewDecision } from './types';

/* -------------------------------------------------------------------------- */
/* 审批动作                                                                    */
/* -------------------------------------------------------------------------- */

interface ReviewActionsProps {
  row: AttendanceRow;
  isSelf: boolean;
  /** 活动已结束/取消 → 后端拒绝，前端同态禁用 */
  disabled: boolean;
  busy: boolean;
  onDecision: (row: AttendanceRow, decision: ReviewDecision) => void;
  /** 移动端卡片里按钮更宽 */
  block?: boolean;
}

export function ReviewActions({ row, isSelf, disabled, busy, onDecision, block = false }: ReviewActionsProps) {
  if (!row.recordId) {
    return <span className="text-[12px] text-fg-subtle">—</span>;
  }
  if (!row.reviewStatus) {
    // 旧后端还没有审批态字段：明确说明，而不是假装「已通过」
    return (
      <span className="text-[11px] text-fg-subtle" title="服务端尚未返回审批态">
        —
      </span>
    );
  }

  const blocked = disabled || isSelf;
  const hint = isSelf ? '不能审批自己的记录' : disabled ? '活动已结束/取消，无法审批' : undefined;
  const sizeClass = block ? 'h-11 flex-1' : 'h-11 sm:h-8';
  const meta = REVIEW_META[row.reviewStatus];

  const button = (decision: ReviewDecision, label: string, variant: 'primary' | 'outline' | 'ghost') => (
    <Button
      size="sm"
      variant={variant}
      className={sizeClass}
      disabled={blocked || busy}
      loading={busy}
      title={hint}
      onClick={() => onDecision(row, decision)}
    >
      {label}
    </Button>
  );

  return (
    <div className={block ? 'flex items-center gap-1.5' : 'flex flex-wrap items-center justify-end gap-1'}>
      {row.reviewStatus === 'pending' ? (
        <>
          {button('approve', '通过', 'primary')}
          {button('reject', '驳回', 'outline')}
        </>
      ) : row.reviewStatus === 'approved' ? (
        <>
          <Badge tone={meta.tone}>{meta.label}</Badge>
          {button('revoke', '作废', 'ghost')}
        </>
      ) : (
        <>
          <Badge tone={meta.tone}>{meta.label}</Badge>
          <Button
            size="sm"
            variant="ghost"
            className={sizeClass}
            disabled={blocked || busy}
            loading={busy}
            title={hint}
            leftIcon={<Undo2 className="size-3.5" />}
            onClick={() => onDecision(row, 'restore')}
          >
            恢复
          </Button>
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 定位 / 设备 / 风险 / 审批留痕（桌面详情浮层 + 移动端卡片共用）                */
/* -------------------------------------------------------------------------- */

/** 风险 kind 数组 → 去重后的中文徽章（未知 kind 交给 riskMeta 兜底，绝不暴露 snake_case） */
export function RiskTags({ kinds }: { kinds: readonly string[] | null | undefined }) {
  const tags = useMemo(() => {
    const seen = new Set<string>();
    const list: { label: string; tone: BadgeTone; hint: string }[] = [];
    (kinds ?? []).forEach((kind) => {
      if (!kind) return;
      const meta = riskMeta(kind);
      if (seen.has(meta.label)) return;
      seen.add(meta.label);
      list.push(meta);
    });
    return list;
  }, [kinds]);

  if (tags.length === 0) {
    return <span className="text-[12px] text-fg-subtle">无风险标记</span>;
  }
  return (
    <span className="flex flex-wrap items-center gap-1">
      {tags.map((tag) => (
        <Badge key={tag.label} tone={tag.tone} title={tag.hint}>
          {tag.label}
        </Badge>
      ))}
    </span>
  );
}

/**
 * 一条记录的「详情」字段：签退时间 / 距围栏 / 定位精度 / 手机共用 / 审批人 / 风险。
 * 桌面表格里塞不下这些列，收进浮层；移动端卡片直接铺开显示（同一份渲染）。
 */
export function RowFacts({
  row,
  withCheckinTime = false,
  className,
}: {
  row: AttendanceRow;
  withCheckinTime?: boolean;
  className?: string;
}) {
  const ext = row as AttendanceRowExt;
  const shared = sharedDeviceText(row.deviceSharedWith);
  const facts: { label: string; value: ReactNode; wide?: boolean }[] = [];

  if (withCheckinTime) {
    facts.push({ label: '签到时间', value: row.checkedAt ? formatDateTime(row.checkedAt) : '—' });
  }
  facts.push(
    { label: '签退时间', value: row.checkedOutAt ? formatDateTime(row.checkedOutAt) : '未签退' },
    { label: '签到方式', value: row.methodLabel ?? '—' },
    { label: '签到距围栏', value: ext.distM == null ? '—' : `${Math.round(ext.distM)} 米` },
    { label: '签到精度', value: ext.accuracy == null ? '—' : `±${Math.round(ext.accuracy)} 米` },
    /**
     * 签退侧留痕。原来这块只有签到那一半 —— 签退记录存了方式/定位/代签人，
     * 界面上完全看不到，班委查「谁在门口代签退的」没有任何依据。
     */
    { label: '签退方式', value: ext.outMethodLabel ?? (row.checkedOutAt ? '—' : '未签退') },
    { label: '签退距围栏', value: ext.outDistM == null ? '—' : `${Math.round(ext.outDistM)} 米` },
    { label: '签退精度', value: ext.outAccuracy == null ? '—' : `±${Math.round(ext.outAccuracy)} 米` },
    {
      label: '签退代签人',
      value: ext.outOperatorSno ?? '本人操作',
    },
    {
      label: '签退审批',
      value: ext.outReviewStatusLabel ?? '—',
    },
    { label: '签退备注', value: ext.outRemark || '—', wide: true },
    {
      label: '审批人',
      value: row.reviewedBy
        ? `${row.reviewedBy}${row.reviewedAt ? ` · ${formatDateTime(row.reviewedAt)}` : ''}`
        : '—',
    },
    { label: '手机共用', value: shared ?? '无', wide: true },
    { label: '风险', value: <RiskTags kinds={row.riskKinds} />, wide: true },
  );
  if (row.ipMasked) {
    facts.push({
      label: '来源 IP',
      value: <span className="font-mono">{row.ipMasked}</span>,
    });
  }

  return (
    <dl className={`grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] ${className ?? ''}`}>
      {facts.map((fact) => (
        <div key={fact.label} className={fact.wide ? 'col-span-2 min-w-0' : 'min-w-0'}>
          <dt className="text-fg-subtle">{fact.label}</dt>
          <dd className="mt-0.5 break-words text-fg-muted">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * 行内「详情」浮层：贴住所在行的按钮，`fixed` + portal 渲染，
 * 避免被表格容器的 `overflow` 裁掉；滚动/缩放时重新定位，ESC / 点外部关闭。
 */
export function RowDetailPopover({
  anchor,
  row,
  onClose,
}: {
  anchor: HTMLElement;
  row: AttendanceRow;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      if (!anchor.isConnected) {
        onClose();
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(324, window.innerWidth - 16);
      const height = panelRef.current?.offsetHeight ?? 260;
      const left = Math.min(
        Math.max(8, rect.left + rect.width / 2 - width / 2),
        Math.max(8, window.innerWidth - width - 8),
      );
      const below = rect.bottom + 6;
      const top =
        below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below;
      setPos((prev) => (prev && prev.top === top && prev.left === left ? prev : { top, left }));
    };
    place();
    // `capture` 才能在表格容器内部滚动时也收到事件
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [anchor, onClose]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      // 触发按钮自己负责 toggle，这里放行，避免「关了又被点开」
      if (anchor.contains(target)) return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`${row.name} 的定位与风险详情`}
      style={{
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        visibility: pos ? 'visible' : 'hidden',
      }}
      className="fixed z-[70] w-[324px] max-w-[calc(100vw-16px)] rounded-card border border-border bg-surface p-3 shadow-pop"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[13px] font-medium text-fg">{row.name}</p>
          <p className="font-mono text-[11px] text-fg-subtle">{row.personSno}</p>
        </div>
        <Badge tone={CHECKIN_STATUS_META[row.status]?.tone ?? 'neutral'} dot>
          {row.statusLabel}
        </Badge>
      </div>
      <RowFacts row={row} withCheckinTime className="mt-2 border-t border-border pt-2" />
      {row.reviewNote ? (
        <p className="mt-2 border-t border-border pt-2 text-[11px] leading-relaxed text-fg-muted">
          审批备注：{row.reviewNote}
        </p>
      ) : null}
      {row.remark ? (
        <p className="mt-1 text-[11px] leading-relaxed text-fg-muted">签到备注：{row.remark}</p>
      ) : null}
    </div>,
    document.body,
  );
}

/* -------------------------------------------------------------------------- */
/* 移动端卡片                                                                  */
