import { Check, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { CHECKIN_STATUS_META, REVIEW_META, formatTimeOfDay, isAwaitingCheckout } from './meta';
import { ReviewActions, RowFacts } from './AttendanceRowParts';
import type { AttendanceRow, ReviewDecision } from './types';

/* -------------------------------------------------------------------------- */

export function MobileAttendanceList({
  rows,
  loading,
  error,
  onRetry,
  markDisabled,
  mySno,
  busyRecordId,
  onMark,
  onOverride,
  onDecision,
  batch,
}: {
  rows: AttendanceRow[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  markDisabled: boolean;
  mySno: string | null;
  busyRecordId: string | null;
  onMark: (row: AttendanceRow) => void;
  onOverride: (row: AttendanceRow) => void;
  onDecision: (row: AttendanceRow, decision: ReviewDecision) => void;
  /** 批量模式：非 null 时每行左侧显示勾选框 */
  batch: { selected: string[]; onToggle: (sno: string) => void } | null;
}) {
  /**
   * 二级展开：默认收起，点一下展开定位/风险/审批留痕与审批按钮。
   *
   * 为什么必须做（2026-12-09）：
   * 原来每张卡都是全展开的 —— 姓名、学号、签到时间、备注、审批备注、
   * 六项 RowFacts（定位/距离/签退时间/签退方式/共用设备/风险）、
   * 再加一排审批按钮，一张卡 250~280px。31 人的班就是 8000px 的滚动，
   * 想找"谁还没签退"只能一屏屏往下翻，这才是真正的"不好查看"。
   *
   * 收起后一张卡约 110px（姓名 + 状态 + 时间 + 改判 + 展开箭头），
   * 同样 31 人 3400px；再配合上面"未签退 12"这类带数字的页签，
   * 基本两下就能定位到人。
   *
   * 默认值：待审的行自动展开 —— 那些是**必须马上处理**的，
   * 藏起来反而要多点一次。用户手动点过之后以手动状态为准（overrides）。
   */
  const [overrides, setOverrides] = useState<Map<string, boolean>>(new Map());
  const toggleOpen = (key: string, next: boolean) =>
    setOverrides((prev) => {
      const map = new Map(prev);
      map.set(key, next);
      return map;
    });
  const allOpen = rows.length > 0 && rows.every((row) => {
    const key = `${row.personSno}-${row.recordId ?? 'absent'}`;
    return overrides.get(key) ?? row.reviewStatus === 'pending';
  });
  const setAllOpen = (next: boolean) =>
    setOverrides(new Map(rows.map((row) => [`${row.personSno}-${row.recordId ?? 'absent'}`, next])));

  if (error) {
    return (
      <Card>
        <p className="text-[13px] font-medium text-fg">考勤明细加载失败</p>
        <p className="mt-1 text-[12px] text-fg-muted">{error}</p>
        <Button variant="outline" size="sm" className="mt-2 h-11" onClick={onRetry}>
          重试
        </Button>
      </Card>
    );
  }

  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 4 }).map((_, index) => (
          <Skeleton key={index} className="h-20 w-full rounded-card" />
        ))}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <Card>
        <EmptyState size="sm" title="没有符合筛选条件的学生" />
      </Card>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <p className="text-[11px] text-fg-subtle">
          共 {rows.length} 人 · 点卡片展开定位与审批
        </p>
        <Button variant="ghost" size="sm" className="h-9 text-[12px]" onClick={() => setAllOpen(!allOpen)}>
          {allOpen ? '全部收起' : '全部展开'}
        </Button>
      </div>
      {rows.map((row) => {
        const revoked = row.reviewStatus === 'revoked';
        const pending = row.reviewStatus === 'pending';
        const key = `${row.personSno}-${row.recordId ?? 'absent'}`;
        const open = overrides.get(key) ?? pending;
        const awaitingCheckout = isAwaitingCheckout(row);
        return (
          <Card
            key={key}
            padding="sm"
            className={pending ? 'border-warning/50 bg-warning-soft/40' : undefined}
          >
            <div className="flex items-start justify-between gap-2">
              {batch ? (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={batch.selected.includes(row.personSno)}
                  aria-label={`选择 ${row.name}`}
                  onClick={() => batch.onToggle(row.personSno)}
                  className={cn(
                    'mt-0.5 flex size-11 shrink-0 items-center justify-center rounded-[8px] border transition-colors',
                    batch.selected.includes(row.personSno)
                      ? 'border-brand bg-brand-soft text-brand'
                      : 'border-border text-fg-subtle',
                  )}
                >
                  {batch.selected.includes(row.personSno) ? (
                    <Check className="size-4" aria-hidden />
                  ) : (
                    <span className="size-3.5 rounded-[3px] border border-current" aria-hidden />
                  )}
                </button>
              ) : null}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
                  <span className={revoked ? 'text-fg-subtle line-through' : 'text-fg'}>{row.name}</span>
                  {row.personSno === mySno ? <Badge tone="outline">本人</Badge> : null}
                  {row.method === 'manual' ? <Badge tone="outline">代签</Badge> : null}
                  {pending ? <Badge tone="warning">待审</Badge> : null}
                  {row.reviewStatus && !pending ? (
                    <Badge tone={REVIEW_META[row.reviewStatus].tone}>
                      {REVIEW_META[row.reviewStatus].label}
                    </Badge>
                  ) : null}
                </p>
                <p className="font-mono text-[11px] text-fg-subtle">{row.personSno}</p>
                <p className="mt-1 text-[11px] text-fg-muted">
                  {row.checkedAt
                    ? `${formatTimeOfDay(row.checkedAt)} · ${row.methodLabel ?? '—'}`
                    : '暂无签到记录'}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Badge tone={CHECKIN_STATUS_META[row.status]?.tone ?? 'neutral'} dot>
                  {row.statusLabel}
                </Badge>
                {/*
                  两个徽标语义不同，别混：
                    · checkoutMissing —— 后端口径，**签退窗口已过**仍未签退（要追人）
                    · awaitingCheckout —— 客观事实，已签到且还没有任何签退记录（窗口未过也算）
                */}
                {row.checkoutMissing ? (
                  <Badge tone="warning">未签退</Badge>
                ) : awaitingCheckout ? (
                  <Badge tone="outline">待签退</Badge>
                ) : null}
                <div className="flex items-center gap-0.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-11 px-2 text-[12px]"
                    disabled={markDisabled}
                    title={
                      row.recordId
                        ? '只改判定，不改签到时间与方式'
                        : '代签 / 补录：写入当前时间并记为班委代签'
                    }
                    onClick={() => (row.recordId ? onOverride(row) : onMark(row))}
                  >
                    {row.recordId ? '改判' : '代签'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-11 text-fg-subtle"
                    aria-expanded={open}
                    aria-label={open ? `收起 ${row.name} 的详情` : `展开 ${row.name} 的详情`}
                    onClick={() => toggleOpen(key, !open)}
                  >
                    <ChevronDown
                      className={cn('size-4 transition-transform duration-150', open && 'rotate-180')}
                      aria-hidden
                    />
                  </Button>
                </div>
              </div>
            </div>

            {open ? (
              <>
                {row.recordId ? (
                  <div className="mt-2 flex justify-end">
                    <Button
                      variant="link"
                      size="sm"
                      className="h-11 px-0 text-[12px] sm:h-7"
                      disabled={markDisabled}
                      onClick={() => onMark(row)}
                    >
                      代签 / 补录
                    </Button>
                  </div>
                ) : null}
                {row.remark ? (
                  <p className="mt-2 border-t border-border pt-2 text-[11px] text-fg-muted">
                    备注：{row.remark}
                  </p>
                ) : null}
                {row.reviewNote ? (
                  <p className="mt-1 text-[11px] text-fg-subtle">审批：{row.reviewNote}</p>
                ) : null}

                {/* 定位/共用设备/风险/审批人直接列出来，不藏进浮层（占位行没有这些留痕） */}
                {row.recordId ? (
                  <RowFacts row={row} className="mt-2 border-t border-border pt-2" />
                ) : null}

                {row.recordId && row.reviewStatus ? (
                  <div className="mt-2 border-t border-border pt-2">
                    <ReviewActions
                      row={row}
                      isSelf={Boolean(mySno) && row.personSno === mySno}
                      disabled={markDisabled}
                      busy={busyRecordId === row.recordId}
                      onDecision={onDecision}
                      block
                    />
                  </div>
                ) : null}
              </>
            ) : null}
          </Card>
        );
      })}
    </div>
  );
}
