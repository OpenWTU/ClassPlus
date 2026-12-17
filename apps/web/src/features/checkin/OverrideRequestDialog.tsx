import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, FileClock, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { ApiError, errorMessage } from '@/lib/api';
import { checkinApi } from './api';
import { checkinKeys } from './keys';
import { overrideRequestFormSchema } from './schemas';
import type { ActivityDetail } from './types';

const STORAGE_PREFIX = 'cp:override-pending:';

function readPendingFlag(activityId: string): boolean {
  try {
    return window.sessionStorage.getItem(`${STORAGE_PREFIX}${activityId}`) === '1';
  } catch {
    return false;
  }
}

function writePendingFlag(activityId: string, value: boolean): void {
  try {
    const key = `${STORAGE_PREFIX}${activityId}`;
    if (value) window.sessionStorage.setItem(key, '1');
    else window.sessionStorage.removeItem(key);
  } catch {
    /* 隐私模式禁写 sessionStorage —— 只影响刷新后的记忆，不影响提交 */
  }
}

export interface OverrideRequestDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activityId: string;
  activityTitle?: string | null;
  /** 预填原因（例如「定位不可用，请班委代签」这条入口） */
  defaultReason?: string;
  /**
   * 补哪一侧：`in` 补签到、`out` 补签退。
   * 原来只能补签到 —— 学生忘扫签退后没有任何自助入口。
   */
  direction?: 'in' | 'out';
  onSubmitted?: () => void;
}

/**
 * 学生「申请补签」对话框（契约 A3）：`POST /activities/:id/overrides` body `{reason 2..200}`。
 *
 * 极简签到页把它当**文字链**的落点（「记录有误？申请补签」/「让班委代签」），
 * 所以这里只管弹窗本身；按钮形态由调用方决定。
 */
export function OverrideRequestDialog({
  open,
  onOpenChange,
  activityId,
  activityTitle,
  defaultReason,
  direction = 'in',
  onSubmitted,
}: OverrideRequestDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  /**
   * 打开时带入入口预填的原因（「走的时候忘了扫签退」这类）。
   * 以前只把它当 placeholder，学生点开弹窗后还得自己重写一遍；
   * 而入口传进来的文案本来就已经是一句完整理由。
   */
  useEffect(() => {
    if (!open) return;
    setReason(defaultReason ?? '');
    setError(null);
  }, [open, defaultReason, activityId]);

  const mutation = useMutation({
    mutationFn: (value: string) =>
      checkinApi.requestOverride(activityId, { reason: value, direction }),
    onSuccess: () => {
      writePendingFlag(activityId, true);
      void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(activityId), exact: true });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.attendance(activityId) });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.todoPrefix });
      toast.success('已提交，等班委审批', '审批通过后这条记录才算到场。');
      setReason('');
      onOpenChange(false);
      onSubmitted?.();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'already_recorded') {
        toast.error(
          direction === 'out' ? '你已有签退记录' : '你已有签到记录',
          '无需补签；如果是判定有误，请联系班委改判。',
        );
        return;
      }
      toast.error(errorMessage(err));
    },
  });

  const handleSubmit = () => {
    const parsed = overrideRequestFormSchema.safeParse({ reason });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '请填写原因');
      return;
    }
    setError(null);
    mutation.mutate(parsed.data.reason);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
      title={direction === 'out' ? '申请补签退' : '申请补签'}
      description={
        activityTitle
          ? `「${activityTitle}」· 提交后由班委审批，通过才算${direction === 'out' ? '签退' : '到场'}`
          : `提交后由班委审批，通过才算${direction === 'out' ? '签退' : '到场'}`
      }
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            取消
          </Button>
          <Button loading={mutation.isPending} leftIcon={<Send className="size-4" />} onClick={handleSubmit}>
            提交申请
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="flex items-start gap-1.5 rounded-card border border-border bg-surface-2 px-3 py-2 text-[12px] text-fg-muted">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-accent" aria-hidden />
          申请不会直接把你记成已到：班委会看到这条申请并审批，同时会记录你填写的理由。
        </p>

        <Field
          label="补签原因"
          required
          hint={`${reason.trim().length} / 200 字，至少 2 个字`}
          error={error ?? undefined}
        >
          <Textarea
            value={reason}
            rows={4}
            maxLength={200}
            invalid={Boolean(error)}
            placeholder={defaultReason ?? '例如：手机没电，到教室时口令已失效'}
            onChange={(event) => {
              setReason(event.target.value);
              setError(null);
            }}
          />
        </Field>
      </div>
    </Dialog>
  );
}

export interface OverrideRequestButtonProps {
  activity: ActivityDetail;
}

/**
 * 「申请补签」整块按钮（详情页在用）。
 *
 * 「待审批」判定三重兜底（后端 A3 还没在详情里下发状态）：
 *  1. 本次会话提交过（`sessionStorage`，刷新也记得）；
 *  2. 详情里下发了 `myOverride.reviewStatus === 'pending'`（后端补齐后自动生效）；
 *  3. 我的签到记录是 `manual` 且 `pending`（补签申请落库后的形态）。
 * 命中任一条 → 按钮变「补签待审批」并禁用，避免重复提交撞 409 `already_recorded`。
 */
export function OverrideRequestButton({ activity }: OverrideRequestButtonProps) {
  const [open, setOpen] = useState(false);
  const [submitted, setSubmitted] = useState(() => readPendingFlag(activity.id));

  const mine = activity.myCheckin ?? null;
  const overridePending =
    submitted ||
    activity.myOverride?.reviewStatus === 'pending' ||
    (mine?.reviewStatus === 'pending' && mine?.method === 'manual');
  const hasRecord = Boolean(mine) && mine?.reviewStatus !== 'rejected';

  const disabled = overridePending || hasRecord;
  const title = overridePending
    ? '已提交补签申请，等班委审批'
    : hasRecord
      ? '你已有签到记录，无需补签'
      : undefined;

  return (
    <>
      <Button
        variant="outline"
        block
        size="lg"
        className="h-12"
        leftIcon={overridePending ? <FileClock className="size-4" /> : <Send className="size-4" />}
        disabled={disabled}
        title={title}
        onClick={() => setOpen(true)}
      >
        {overridePending ? '补签待审批' : '申请补签'}
      </Button>

      <OverrideRequestDialog
        open={open}
        onOpenChange={setOpen}
        activityId={activity.id}
        activityTitle={activity.title}
        onSubmitted={() => setSubmitted(true)}
      />
    </>
  );
}
