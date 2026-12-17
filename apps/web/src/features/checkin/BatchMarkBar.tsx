import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, LogIn, LogOut, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { checkinApi } from './api';
import { checkinKeys } from './keys';
import type { CheckinDirection } from './types';

export interface BatchMarkBarProps {
  activityId: string;
  /** 选中的学号（父组件持有，批量提交后由父组件清空） */
  selected: string[];
  /** 清空选择 */
  onClear: () => void;
  /** 该活动是否开了签退（`policy.allowCheckout`）——没开时「批量签退」置灰并说明原因 */
  allowCheckout: boolean;
  /** 活动已结束/取消 → 全部禁用（后端同态拒绝） */
  disabled: boolean;
  /** 学号 → 姓名（失败清单里给人看，而不是干巴巴的学号） */
  nameOf?: (sno: string) => string | undefined;
}

interface FailedItem {
  sno: string;
  reason: string;
}

/**
 * 批量代签操作条（契约 A2）：`POST /activities/:id/checkins/batch`
 * body `{direction, snos}` → `{succeeded, failed}`。
 *
 * 语义要点：
 *  - 逐人独立，**失败不影响他人**：所以成功 toast 只报汇总，失败必须逐人列原因；
 *  - 「批量签退」在没有开启签退的活动上会被后端拒绝 → 前端先禁用并给出说明；
 *  - 提交成功后清空选择并让父组件刷新明细/详情/列表。
 */
export function BatchMarkBar({
  activityId,
  selected,
  onClear,
  allowCheckout,
  disabled,
  nameOf,
}: BatchMarkBarProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState<FailedItem[]>([]);
  const [running, setRunning] = useState<CheckinDirection | null>(null);

  const count = selected.length;

  /** 换活动后旧的失败清单/运行态都属于上一个活动，不能留在新活动下面 */
  useEffect(() => {
    setFailed([]);
    setRunning(null);
  }, [activityId]);

  const mutation = useMutation({
    mutationFn: (direction: CheckinDirection) =>
      checkinApi.batchMark(activityId, { direction, snos: selected }),
    onMutate: (direction) => {
      setRunning(direction);
      setFailed([]);
    },
    onSuccess: (data, direction) => {
      const succeeded = data.succeeded ?? [];
      const failures = data.failed ?? [];
      void queryClient.invalidateQueries({ queryKey: checkinKeys.attendance(activityId) });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(activityId), exact: true });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });

      const verb = direction === 'out' ? '签退' : '签到';
      if (failures.length === 0) {
        toast.success(`批量${verb}完成`, `${succeeded.length} 人全部成功`);
      } else {
        toast.warning(
          `批量${verb}：${succeeded.length} 人成功，${failures.length} 人失败`,
          failures
            .slice(0, 3)
            .map((item) => `${nameOf?.(item.sno) ?? item.sno}：${item.reason}`)
            .join('；'),
        );
        setFailed(failures.map((item) => ({ sno: item.sno, reason: item.reason })));
      }
      onClear();
    },
    onError: (error) => {
      toast.error(errorMessage(error));
    },
    onSettled: () => {
      setRunning(null);
    },
  });

  const submit = (direction: CheckinDirection) => {
    if (count === 0 || disabled) return;
    if (direction === 'out' && !allowCheckout) return;
    mutation.mutate(direction);
  };

  /**
   * 提交成功后父组件会清空勾选（count=0），但失败清单必须继续显示 ——
   * 原来这里一看到 count=0 就 return null，逐人失败原因在 toast 消失后
   * 就再也看不到了。只有「没选人且没有失败记录」时才整体不渲染。
   */
  if (count === 0 && failed.length === 0) return null;

  return (
    <div className="space-y-2">
      {count > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-card border border-brand/40 bg-brand-soft px-3 py-2.5">
        <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-fg">
          已选 <strong className="font-semibold tabular-nums">{count}</strong> 人
          <span className="text-fg-muted"> · 代签会写入当前时间，结果为「代签」</span>
        </p>
        <Button
          size="sm"
          className="h-11 sm:h-8"
          leftIcon={<LogIn className="size-3.5" />}
          disabled={disabled || mutation.isPending}
          loading={running === 'in'}
          onClick={() => submit('in')}
        >
          批量签到
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-11 sm:h-8"
          leftIcon={<LogOut className="size-3.5" />}
          disabled={disabled || mutation.isPending || !allowCheckout}
          loading={running === 'out'}
          title={allowCheckout ? undefined : '该活动未开启签退'}
          onClick={() => submit('out')}
        >
          批量签退
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-11 sm:h-8"
          leftIcon={<X className="size-3.5" />}
          disabled={mutation.isPending}
          onClick={() => {
            setFailed([]);
            onClear();
          }}
        >
          清空选择
        </Button>
        </div>
      ) : null}

      {failed.length > 0 ? (
        <div className="rounded-card border border-warning/40 bg-warning-soft px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
            <CircleAlert className="size-3.5 shrink-0 text-warning" aria-hidden />
            {failed.length} 人代签失败（其余人已生效，可单独处理这些人）
          </p>
          <ul className="mt-1.5 space-y-1">
            {failed.map((item) => (
              <li
                key={item.sno}
                className={cn('flex flex-wrap items-baseline gap-x-2 text-[12px] text-fg-muted')}
              >
                <span className="font-medium text-fg">
                  {nameOf?.(item.sno) ?? '未知姓名'}
                </span>
                <span className="font-mono text-[11px] text-fg-subtle">{item.sno}</span>
                <span className="text-warning">{item.reason}</span>
              </li>
            ))}
          </ul>
          <Button
            variant="link"
            size="sm"
            className="mt-1 h-11 px-0 text-[12px] sm:h-7"
            onClick={() => setFailed([])}
          >
            知道了
          </Button>
        </div>
      ) : null}
    </div>
  );
}
