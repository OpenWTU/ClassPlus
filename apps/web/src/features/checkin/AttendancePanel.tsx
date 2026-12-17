import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Gavel, Hourglass, ListChecks, Undo2, UserCog } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { DataTable, type Column } from '@/components/DataTable';
import { Badge } from '@/components/ui/badge';
import type { BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ManualMarkDialog } from './ManualMarkDialog';
import { OverrideStatusDialog } from './OverrideStatusDialog';
import { BatchMarkBar } from './BatchMarkBar';
import { ReviewDialog } from './ReviewDialog';
import type { NoteDecision } from './ReviewDialog';
import { checkinApi } from './api';
import { checkinKeys } from './keys';
import { riskMeta, sharedDeviceText } from './riskMeta';
import {
  CHECKIN_STATUS_META,
  DEAD_STATUSES,
  REVIEW_DONE_LABEL,
  REVIEW_META,
  formatDateTime,
  formatTimeOfDay,
} from './meta';
import { useIsMobile } from './useIsMobile';
import type { ActivityDetail, AttendanceRow, ReviewDecision } from './types';

const FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '待审' },
  { value: 'present', label: '已签到' },
  { value: 'late', label: '迟到' },
  { value: 'absent', label: '未签到' },
  { value: 'leave', label: '请假' },
  /**
   * 「未签退」——班委在教室里真正要追的一类人。
   *
   * 原来六个页签只覆盖"签到侧"的状态，签到完之后还剩谁没签退，
   * 只能一屏屏翻卡片自己数。只有在活动开了签退时这个页签才有意义，
   * 渲染时会按 `policy.allowCheckout` 过滤掉。
   */
  { value: 'checkout-missing', label: '未签退' },
] as const;

type FilterValue = (typeof FILTERS)[number]['value'];

/**
 * 「未签退」的唯一判定口径。
 *
 * 只看**客观事实**：已签到（approved 的 present/late）且 `checkedOutAt` 为空。
 * 不看签退窗口是否关闭，也不看后端 `checkoutMissing`（那是「逾期」语义，给结算用）。
 *
 * 排除项各有理由：
 *   · `placeholder`（未签到的人）—— 本来就没签到，谈不上没签退
 *   · `reviewStatus !== 'approved'` —— 待审/已驳回的签到不算数，与他处口径一致
 *   · `status === 'absent'` / `'leave'` —— 缺席和请假不需要签退
 *
 * 顶部统计、筛选页签、卡片徽标三处都用它 —— 以前同一个判断在统计里写了
 * 一遍、在别处又各写一遍，口径迟早跑偏。
 */
function isAwaitingCheckout(row: AttendanceRow): boolean {
  return (
    !row.placeholder &&
    row.reviewStatus === 'approved' &&
    row.checkedOutAt === null &&
    (row.status === 'present' || row.status === 'late')
  );
}

function matches(row: AttendanceRow, filter: FilterValue): boolean {
  if (filter === 'all') return true;
  if (filter === 'pending') return row.reviewStatus === 'pending';
  if (filter === 'present') return row.status === 'present' || row.status === 'early';
  if (filter === 'checkout-missing') return isAwaitingCheckout(row);
  return row.status === filter;
}

export interface AttendancePanelProps {
  activity: ActivityDetail;
  /** 只有班委及以上能看到明细（接口本身 `@RequireRole('class_officer')`） */
  canManage: boolean;
  /** 待审条数回填给顶部统计卡（明细是唯一准确的来源） */
  onPendingChange?: (pending: number | null) => void;
  /**
   * 「未签退」条数回填给顶部统计卡。
   *
   * 口径 = **已签到但还没有任何有效签退记录**的人数，与签退窗口是否关闭无关。
   * `null` 表示不该显示这张卡（活动没开签退 / 明细还没到）。
   *
   * ⚠️ 2026-12-07 修：原来这里回填的是后端 `checkoutMissing === true` 的行数，
   * 而那个字段的语义是「**签退窗口已过**仍未签退」（见 checkin.service 的
   * `checkoutOverdue && !checkedOutAt`，结算也依赖它）。
   * 结果就是：晚自习 21:00 结束、签退窗口到 21:15，21:08 时全班 3 人没签退，
   * 卡片却显示「未签退 0 人」—— 因为窗口还没关，后端不会标 checkoutMissing。
   * 从用户视角看就是荒谬的：明明有人没签退，你告诉我 0。
   * 现在改成前端自己数，窗口内外都给真实数字，只把「还能不能补」交给 hint 说明。
   */
  onCheckoutMissingChange?: (missing: number | null) => void;
}

/** 明细行的唯一键：占位行（未签到）没有 recordId */
function rowKeyOf(row: AttendanceRow): string {
  return `${row.personSno}-${row.recordId ?? 'absent'}`;
}

/**
 * 后端 `CheckinDetailRow` 已下发签到与签退两侧的留痕，前端 `types.ts` 的
 * `AttendanceRow` 未逐一声明，这里用局部扩展兜底：
 * 不猜值、不强断言数据库形状，缺失时一律显示「—」。
 */
interface AttendanceRowExt extends AttendanceRow {
  /** 签到：距围栏圆心米数 / 定位精度（米） */
  distM?: number | null;
  accuracy?: number | null;
  /** 签退侧留痕：方式 / 定位 / 代签人 / 审批 / 备注 */
  outRecordId?: string | null;
  outMethod?: string | null;
  outMethodLabel?: string | null;
  outDistM?: number | null;
  outAccuracy?: number | null;
  outOperatorSno?: string | null;
  outReviewStatus?: string | null;
  outReviewStatusLabel?: string | null;
  outRemark?: string | null;
}

/**
 * 考勤表：状态筛选 + 表格（桌面）/ 卡片（<768）+ 改判 + **审批**（契约 §3）。
 *
 * 审批列按 `reviewStatus` 渲染：
 *  - `pending`（黄）→ [通过] [驳回]
 *  - `approved` → 「已通过」+ [作废]
 *  - `rejected`（红）→ [恢复]
 *  - `revoked`（灰）→ [恢复]
 *  `rejected` 与 `revoked` 语义不同（补签被驳回 / 本次打卡作废），文案不合并。
 *  自己的记录不能自审：后端回 403 `self_review`，前端直接把按钮置灰。
 */
export function AttendancePanel({
  activity,
  canManage,
  onPendingChange,
  onCheckoutMissingChange,
}: AttendancePanelProps) {
  const isMobile = useIsMobile();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const mySno = user?.sno ?? null;

  const [filter, setFilter] = useState<FilterValue>('all');
  const [target, setTarget] = useState<AttendanceRow | null>(null);
  /** 「改判」目标：走 PATCH 只改判定，不改签到时间（与「代签」分开） */
  const [overrideTarget, setOverrideTarget] = useState<AttendanceRow | null>(null);
  const [markOpen, setMarkOpen] = useState(false);
  const [noteTarget, setNoteTarget] = useState<{ row: AttendanceRow; decision: NoteDecision } | null>(
    null,
  );
  /** 行内「详情」浮层：key 定位到行，anchor 是触发按钮（用于贴着行定位） */
  const [detail, setDetail] = useState<{ key: string; anchor: HTMLElement } | null>(null);
  /** 批量代签：勾选中的学号。空数组 = 没进批量模式 */
  const [batchMode, setBatchMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);

  const toggleSelect = useCallback((sno: string) => {
    setSelected((prev) => (prev.includes(sno) ? prev.filter((x) => x !== sno) : [...prev, sno]));
  }, []);

  const attendance = useQuery({
    queryKey: checkinKeys.attendance(activity.id),
    queryFn: () => checkinApi.attendance(activity.id),
    enabled: canManage,
  });

  const markDisabled = DEAD_STATUSES.includes(activity.status);

  /**
   * 切活动时复位筛选/改判目标/详情浮层/批量勾选。
   * 一样是「路由换参数不重挂载」的坑：`target` 留着上个活动的人时，
   * 对话框打开会对着错误的活动提交改判。
   */
  useEffect(() => {
    setFilter('all');
    setTarget(null);
    setOverrideTarget(null);
    setMarkOpen(false);
    setNoteTarget(null);
    setDetail(null);
    setBatchMode(false);
    setSelected([]);
  }, [activity.id]);

  const rows = useMemo(() => attendance.data?.items ?? [], [attendance.data?.items]);
  const pendingRows = useMemo(
    () => rows.filter((row) => row.reviewStatus === 'pending'),
    [rows],
  );
  const filtered = useMemo(() => rows.filter((row) => matches(row, filter)), [rows, filter]);
  /** 活动是否开了签退。纯读 policy，提前算出来给页签/统计/卡片共用 */
  const allowCheckout = Boolean(activity.policy?.allowCheckout);

  /** 「还没签退」人数 —— 顶部统计卡用（口径见 `isAwaitingCheckout`） */
  const awaitingCheckoutCount = useMemo(
    () => rows.filter(isAwaitingCheckout).length,
    [rows],
  );

  /**
   * 每个页签的条数。
   *
   * 班委扫一眼就知道该点哪个：迟到 3 / 未签到 1 / 未签退 12，
   * 不用逐个页签点开数。只给"要处理"的页签挂数字，
   * 全部/已签到/请假不挂 —— 七个药丸每个都带数字，320px 上就没有一行放得下了。
   */
  const filterCounts = useMemo(() => {
    const counts: Record<FilterValue, number> = {
      all: rows.length,
      pending: 0,
      present: 0,
      late: 0,
      absent: 0,
      leave: 0,
      'checkout-missing': 0,
    };
    for (const row of rows) {
      if (row.reviewStatus === 'pending') counts.pending += 1;
      if (row.status === 'present' || row.status === 'early') counts.present += 1;
      if (row.status === 'late') counts.late += 1;
      if (row.status === 'absent') counts.absent += 1;
      if (row.status === 'leave') counts.leave += 1;
      if (isAwaitingCheckout(row)) counts['checkout-missing'] += 1;
    }
    return counts;
  }, [rows]);

  const detailRow = useMemo(
    () => (detail ? (rows.find((row) => rowKeyOf(row) === detail.key) ?? null) : null),
    [detail, rows],
  );

  // 顶部「待审 N」以明细为准（`activity.stats.pending` 旧后端没有）
  useEffect(() => {
    onPendingChange?.(attendance.data ? pendingRows.length : null);
  }, [attendance.data, pendingRows.length, onPendingChange]);

  /**
   * 顶部「未签退 N」同样以明细为准（`stats.checkoutMissing` 后端没有这个字段）。
   *
   * 活动没开签退（`policy.allowCheckout === false`）时传 `null`：
   * 那种活动本来就没有"签退"这个环节，卡片不该出现 —— 显示「未签退 31 人」会很吓人。
   */
  useEffect(() => {
    onCheckoutMissingChange?.(
      attendance.data && allowCheckout ? awaitingCheckoutCount : null,
    );
  }, [attendance.data, allowCheckout, awaitingCheckoutCount, onCheckoutMissingChange]);

  // 行被筛掉/刷新掉后收起浮层，避免浮层挂在已经不存在的行上
  useEffect(() => {
    if (detail && !detailRow) setDetail(null);
  }, [detail, detailRow]);

  const reviewMutation = useMutation({
    mutationFn: (vars: { row: AttendanceRow; decision: ReviewDecision; note?: string }) => {
      if (!vars.row.recordId) throw new Error('missing-record');
      return checkinApi.review(activity.id, vars.row.recordId, {
        decision: vars.decision,
        note: vars.note?.trim() || undefined,
      });
    },
    onSuccess: (_data, vars) => {
      void queryClient.invalidateQueries({ queryKey: checkinKeys.attendance(activity.id) });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(activity.id), exact: true });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      // 顶部「风险 N」来自 /risks，审批状态变化会影响风险归属，一起刷
      void queryClient.invalidateQueries({ queryKey: checkinKeys.risks(activity.id) });
      toast.success(REVIEW_DONE_LABEL[vars.decision], `${vars.row.name} · ${vars.row.personSno}`);
      setNoteTarget(null);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'self_review') {
        toast.error('不能审批自己的记录', '请找其他班委处理这一条。');
        return;
      }
      if (err instanceof Error && err.message === 'missing-record') {
        toast.error('这条记录没有签到 ID，无法审批');
        return;
      }
      toast.error(errorMessage(err));
    },
  });

  const busyRecordId =
    reviewMutation.isPending && reviewMutation.variables?.row.recordId
      ? reviewMutation.variables.row.recordId
      : null;

  const runDecision = (row: AttendanceRow, decision: ReviewDecision, note?: string) => {
    reviewMutation.mutate({ row, decision, note });
  };

  const handleDecision = (row: AttendanceRow, decision: ReviewDecision) => {
    if (decision === 'reject' || decision === 'revoke') {
      setNoteTarget({ row, decision });
      return;
    }
    runDecision(row, decision);
  };

  /**
   * 批量模式下在最前面插一列勾选框。
   * 只给移动卡片加勾选是不够的 —— 桌面表格是主战场（班委多在电脑上点名），
   * 那条路径没有勾选框就选不了人，批量条永远不出现（`count === 0` 时它是 null）。
   */
  const columns: Column<AttendanceRow>[] = [
    ...(batchMode
      ? [
          {
            key: '__select',
            header: '',
            width: '48px',
            cell: (row: AttendanceRow) => {
              const on = selected.includes(row.personSno);
              return (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  aria-label={`选择 ${row.name}`}
                  onClick={() => toggleSelect(row.personSno)}
                  className={cn(
                    'grid size-6 place-items-center rounded-[6px] border transition-colors',
                    on ? 'border-brand bg-brand text-brand-fg' : 'border-border text-fg-subtle',
                  )}
                >
                  {on ? <Check className="size-4" aria-hidden /> : null}
                </button>
              );
            },
          } as Column<AttendanceRow>,
        ]
      : []),
    {
      key: 'sno',
      header: '学号',
      width: '128px',
      cell: (row) => <span className="font-mono text-[12px] text-fg-muted">{row.personSno}</span>,
    },
    {
      key: 'name',
      header: '姓名',
      cell: (row) => {
        const revoked = row.reviewStatus === 'revoked';
        return (
          <span className="flex flex-wrap items-center gap-1.5">
            <span
              className={
                revoked ? 'font-medium text-fg-subtle line-through' : 'font-medium text-fg'
              }
            >
              {row.name}
            </span>
            {row.personSno === mySno ? <Badge tone="outline">本人</Badge> : null}
            {row.placeholder ? null : row.method === 'manual' ? <Badge tone="outline">代签</Badge> : null}
            {row.reviewStatus === 'pending' ? <Badge tone="warning">待审</Badge> : null}
            {row.checkoutMissing ? <Badge tone="warning">未签退</Badge> : null}
            {row.riskKinds && row.riskKinds.length > 0 ? (
              <Badge tone="danger" title={row.riskKinds.map((kind) => riskMeta(kind).label).join(' / ')}>
                风险 {row.riskKinds.length}
              </Badge>
            ) : null}
          </span>
        );
      },
    },
    {
      key: 'status',
      header: '状态',
      align: 'center',
      cell: (row) => (
        <Badge tone={CHECKIN_STATUS_META[row.status]?.tone ?? 'neutral'} dot>
          {row.statusLabel}
        </Badge>
      ),
    },
    {
      key: 'time',
      header: '签到 / 签退',
      hideBelow: 'sm',
      cell: (row) => (
        <div className="tabular-nums leading-tight">
          <p className="text-fg-muted">{row.checkedAt ? formatDateTime(row.checkedAt) : '—'}</p>
          {row.checkedAt ? (
            <p className="mt-0.5 text-[11px] text-fg-subtle">
              退 {row.checkedOutAt ? formatDateTime(row.checkedOutAt) : '—'}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      key: 'method',
      header: '方式',
      hideBelow: 'md',
      align: 'center',
      cell: (row) => {
        const ext2 = row as AttendanceRowExt;
        // 两行分开：上=签到方式，下=签退方式（原来只显示签到那一半）
        return (
          <span className="text-[12px] leading-tight">
            <span className="block text-fg-muted">{row.methodLabel ?? '—'}</span>
            {ext2.outMethodLabel ? (
              <span className="mt-0.5 block text-[11px] text-fg-subtle">退 {ext2.outMethodLabel}</span>
            ) : null}
          </span>
        );
      },
    },
    {
      key: 'remark',
      header: '备注',
      hideBelow: 'lg',
      cell: (row) => (
        <span className="line-clamp-1 text-[12px] text-fg-subtle" title={row.reviewNote ?? undefined}>
          {row.remark ?? (row.reviewNote ? `审批：${row.reviewNote}` : '—')}
        </span>
      ),
    },
    {
      key: 'detail',
      header: '详情',
      align: 'center',
      width: '64px',
      cell: (row) => {
        const key = rowKeyOf(row);
        const open = detail?.key === key;
        // 占位行（未签到）没有任何定位/风险/审批留痕，不给一个点开全是「—」的按钮
        if (!row.recordId) {
          return <span className="text-[12px] text-fg-subtle">—</span>;
        }
        return (
          <Button
            variant="ghost"
            size="sm"
            className="h-11 px-2 sm:h-8"
            aria-expanded={open}
            aria-label={`${row.name} 的定位与风险详情`}
            title="距围栏 / 精度 / 手机共用 / 风险 / 审批人"
            rightIcon={
              <ChevronDown
                className={open ? 'size-3.5 rotate-180 transition-transform' : 'size-3.5 transition-transform'}
                aria-hidden
              />
            }
            onClick={(event) => {
              const anchor = event.currentTarget;
              setDetail((prev) => (prev && prev.key === key ? null : { key, anchor }));
            }}
          >
            {/* 中等宽度只留图标（+ 箭头），lg 以上才出「详情」两个字，给表格省宽度 */}
            <span className="hidden lg:inline">详情</span>
          </Button>
        );
      },
    },
    {
      key: 'review',
      header: '审批',
      align: 'right',
      width: '172px',
      cell: (row) => (
        <ReviewActions
          row={row}
          isSelf={Boolean(mySno) && row.personSno === mySno}
          disabled={markDisabled}
          busy={busyRecordId === row.recordId}
          onDecision={handleDecision}
        />
      ),
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      width: '160px',
      hideBelow: 'sm',
      cell: (row) => (
        <div className="flex items-center justify-end gap-0.5">
          {row.recordId ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-11 sm:h-8"
              leftIcon={<UserCog className="size-3.5" />}
              disabled={markDisabled}
              title="只改判定，不改签到时间与方式"
              onClick={() => setOverrideTarget(row)}
            >
              改判
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="h-11 sm:h-8"
            disabled={markDisabled}
            title="代签 / 补录：写入当前时间并记为班委代签"
            onClick={() => {
              setTarget(row);
              setMarkOpen(true);
            }}
          >
            代签
          </Button>
        </div>
      ),
    },
  ];

  /**
   * 页签数据：活动没开签退时不渲染「未签退」——那种活动本来就没有签退环节，
   * 留一个永远 0 的页签只会让人怀疑是不是坏了。
   */
  const filterItems = useMemo(
    () =>
      FILTERS.filter((item) => item.value !== 'checkout-missing' || allowCheckout).map((item) => {
        const n = filterCounts[item.value];
        const showCount = item.value === 'pending' || item.value === 'late' ||
          item.value === 'absent' || item.value === 'checkout-missing';
        return {
          value: item.value,
          label: item.label,
          badge:
            showCount && n > 0 ? (
              <Badge
                tone={item.value === 'pending' || item.value === 'checkout-missing' ? 'warning' : 'neutral'}
                className="ml-0.5"
              >
                {n}
              </Badge>
            ) : undefined,
        };
      }),
    [allowCheckout, filterCounts],
  );

  const footer = (
    <p className="text-[12px] text-fg-muted">
      应到 {activity.stats?.total ?? 0} 人 · 共 {rows.length} 行
      {filter === 'all' ? '' : ` · 当前筛选 ${filtered.length} 行`}
      {pendingRows.length > 0 ? ` · 待审 ${pendingRows.length} 条` : ''}
      {markDisabled ? ' · 活动已结束/取消，无法改判或审批' : ''}
    </p>
  );

  const handleNoteConfirm = (note: string) => {
    if (!noteTarget) return;
    runDecision(noteTarget.row, noteTarget.decision, note);
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-fg">考勤明细</h3>
        <Tabs
          variant="pill"
          /* 七个页签在 320px 上放不下一行，换行而不是横滚（横滚没有提示，等于藏起来） */
          className="flex-wrap [&>button]:h-10 sm:[&>button]:h-8"
          items={filterItems}
          value={filter}
          onChange={(value) => setFilter(value as FilterValue)}
        />
      </div>

      {pendingRows.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-card border border-warning/40 bg-warning-soft px-3 py-2.5">
          <Hourglass className="size-4 shrink-0 text-warning" aria-hidden />
          <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-fg">
            有 <strong className="font-semibold">{pendingRows.length}</strong> 条记录待审：时间/距离异常会自动升级为
            待审，<span className="font-medium">在审批前不计入出勤</span>。请逐行点「通过 / 驳回」。
          </p>
          <Button
            variant="outline"
            size="sm"
            className="h-11 sm:h-8"
            leftIcon={<Gavel className="size-3.5" />}
            onClick={() => setFilter('pending')}
          >
            只看待审
          </Button>
        </div>
      ) : null}

      {/* 批量代签入口：班委在教室里要一次点几十人，逐个点不现实 */}
      {canManage ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={batchMode ? 'primary' : 'outline'}
            size="sm"
            className="h-11 sm:h-8"
            leftIcon={<ListChecks className="size-3.5" />}
            disabled={markDisabled}
            onClick={() => {
              setBatchMode((prev) => !prev);
              setSelected([]);
            }}
          >
            {batchMode ? '退出批量' : '批量代签'}
          </Button>
          {batchMode ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-11 sm:h-8"
              onClick={() => setSelected(filtered.map((row) => row.personSno))}
            >
              全选当前 {filtered.length} 人
            </Button>
          ) : null}
          {markDisabled ? (
            <span className="text-[11px] text-fg-subtle">活动已结束/取消，批量代签不可用</span>
          ) : null}
        </div>
      ) : null}

      {batchMode ? (
        <>
          {/* 一个人都没选时 BatchMarkBar 自己返回 null，这里补一句「接下来做什么」 */}
          {selected.length === 0 ? (
            <p className="rounded-card border border-border bg-surface-2 px-3 py-2.5 text-[12px] text-fg-muted">
              勾选左侧方框选人，或用上面的「全选当前 {filtered.length} 人」。选好后会出现「批量签到 / 批量签退」。
            </p>
          ) : null}
          <BatchMarkBar
            activityId={activity.id}
            selected={selected}
            onClear={() => setSelected([])}
            allowCheckout={Boolean(activity.policy?.allowCheckout)}
            disabled={markDisabled}
            nameOf={(sno) => rows.find((row) => row.personSno === sno)?.name}
          />
        </>
      ) : null}

      {isMobile ? (
        <MobileAttendanceList
          rows={filtered}
          loading={attendance.isLoading}
          error={attendance.isError ? errorMessage(attendance.error) : null}
          onRetry={() => void attendance.refetch()}
          markDisabled={markDisabled}
          mySno={mySno}
          busyRecordId={busyRecordId}
          onMark={(row) => {
            setTarget(row);
            setMarkOpen(true);
          }}
          onOverride={(row) => setOverrideTarget(row)}
          onDecision={handleDecision}
          batch={batchMode ? { selected, onToggle: toggleSelect } : null}
        />
      ) : (
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={(row) => `${row.personSno}-${row.recordId ?? 'absent'}`}
          loading={attendance.isLoading}
          error={attendance.isError ? errorMessage(attendance.error) : null}
          onRetry={() => void attendance.refetch()}
          empty={<EmptyState size="sm" title="没有符合筛选条件的学生" />}
          footer={footer}
        />
      )}

      <ManualMarkDialog
        open={markOpen}
        onOpenChange={setMarkOpen}
        activityId={activity.id}
        row={target}
        // 活动没开签退时不显示「代签退」选项
        allowCheckout={Boolean(activity.policy?.allowCheckout)}
      />

      <OverrideStatusDialog
        open={Boolean(overrideTarget)}
        onOpenChange={(open) => {
          if (!open) setOverrideTarget(null);
        }}
        activityId={activity.id}
        row={overrideTarget}
      />

      {detail && detailRow ? (
        <RowDetailPopover anchor={detail.anchor} row={detailRow} onClose={() => setDetail(null)} />
      ) : null}

      <ReviewDialog
        open={Boolean(noteTarget)}
        onOpenChange={(open) => {
          if (!open) setNoteTarget(null);
        }}
        decision={noteTarget?.decision ?? 'revoke'}
        row={noteTarget?.row ?? null}
        submitting={reviewMutation.isPending}
        onConfirm={handleNoteConfirm}
      />
    </section>
  );
}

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

function ReviewActions({ row, isSelf, disabled, busy, onDecision, block = false }: ReviewActionsProps) {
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
function RiskTags({ kinds }: { kinds: readonly string[] | null | undefined }) {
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
function RowFacts({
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
function RowDetailPopover({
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
/* -------------------------------------------------------------------------- */

function MobileAttendanceList({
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
