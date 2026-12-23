import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarX, Search, Send, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { leaveApi } from './api';
import { leaveKeys } from './keys';
import { formatDateTime } from './meta';
import type { CreateLeaveBody } from './types';

export interface LeaveFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  /**
   * 班委批量请假：传了就替这些学号请，而不是给自己请。
   * 后端校验班委及以上权限：班长/管理员代请直接准假，班委代请只落初审、等班长终审。
   */
  snos?: string[];
}

interface FormErrors {
  picked?: string;
  persons?: string;
  reason?: string;
}

/** 事由常用语：点一下就填，移动端少打字 */
const REASON_PRESETS = ['身体不适需休息', '校外就医', '家中有事需回家', '竞赛/活动外出'];

const REASON_MIN = 2;
const REASON_MAX = 500;
/** 与 shared createLeaveSchema 的上限保持一致 */
const ACTIVITY_MAX = 20;
const PERSON_MAX = 60;

interface SubmitVars {
  body: CreateLeaveBody;
  batch: boolean;
  personCount: number;
  activityCount: number;
}

/**
 * 提交请假（`POST /leaves?classCode=`）。
 *
 * 校验口径（与后端 `createLeaveSchema` + `leave.service.ts` 对齐）：
 *  - 事由 2–500 字（纯空格不算字）；
 *  - 结束必须**晚于**开始（同一时刻等于 0 分钟，后端只挡早于，前端把等号也挡掉）；
 *  - 开始时间只允许回溯 3 天（更早的补请只能线下找班长）；
 *  - 同一时段的重复单由后端报 `leave_overlap`，前端把 message 原样 toast 出来。
 */
export function LeaveFormDialog({ open, onOpenChange, classCode, snos }: LeaveFormDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { canManage, canOfficer, user } = useAuth();
  /** 班委及以上都可以替同学发起请假；班长/管理员会直接准假，班委代请需班长终审 */
  const canProxy = canOfficer || canManage;

  /** 勾选的活动 id（一次可以请多个未开始的签到） */
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  /** 班委批量：勾选的学号；空表示只给自己请 */
  const [pickedSnos, setPickedSnos] = useState<string[]>(snos ?? []);
  const [personSearch, setPersonSearch] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FormErrors>({});

  // 每次打开都清空勾选
  useEffect(() => {
    if (!open) return;
    setPickedIds([]);
    setPickedSnos(snos ?? []);
    setPersonSearch('');
    setReason('');
    setErrors({});
  }, [open, snos]);

  /**
   * 可请假的活动 = 本班、签到类、**还没开始**。
   * 已经开始的只能找班委补假 —— 自助入口放开就等于考勤没有约束力。
   */
  const optionsQuery = useQuery({
    queryKey: ['leave', 'options', classCode],
    queryFn: async () => {
      const now = Date.now();
      const rows: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      let page = 1;
      // 活动列表按 startAt 倒序，只取前 50 条时若未来活动超过一页，
      // 最早（也最可能本次要请）的那些会被截掉；按 total 取完未来活动。
      for (;;) {
        const res = await api.get<{ items: Array<Record<string, unknown>>; total?: number }>('/activities', {
          query: {
            checkinEnabled: 'true',
            from: new Date(now).toISOString(),
            classCode: classCode ?? undefined,
            page,
            size: 200,
          },
        });
        const batch = res.items ?? [];
        const before = rows.length;
        for (const row of batch) {
          const id = String(row.id ?? '');
          if (!id || seen.has(id)) continue;
          seen.add(id);
          rows.push(row);
        }
        const total = typeof res.total === 'number' ? res.total : rows.length;
        if (batch.length === 0 || rows.length >= total) break;
        if (rows.length === before) break;
        page += 1;
      }
      return rows
        .map((row: Record<string, unknown>) => ({
          id: String(row.id ?? ''),
          title: String(row.title ?? ''),
          startAt: String(row.startAt ?? ''),
          status: String(row.status ?? ''),
        }))
        // 与服务端 LeaveService.assertLeaveable 同口径：只允许 open/paused 且未开始的活动
        .filter(
          (row) =>
            row.id &&
            new Date(row.startAt).getTime() > now &&
            (row.status === 'open' || row.status === 'paused'),
        )
        .sort((a: { startAt: string }, b: { startAt: string }) => a.startAt.localeCompare(b.startAt));
    },
    enabled: open && Boolean(classCode),
    staleTime: 30_000,
  });

  /** 班委：成员列表（批量请假用） */
  const personsQuery = useQuery({
    queryKey: ['leave', 'persons', classCode],
    queryFn: async () => {
      const rows: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      let page = 1;
      // 花名册接口单页上限 200；超过一页时继续取，避免班委漏选同学。
      for (;;) {
        const res = await api.get<{ items: Array<Record<string, unknown>>; total?: number }>('/identity/persons', {
          query: {
            classCode: classCode ?? undefined,
            page,
            size: 200,
          },
        });
        const batch = res.items ?? [];
        const before = rows.length;
        for (const row of batch) {
          const sno = String(row.sno ?? '');
          if (!sno || seen.has(sno)) continue;
          seen.add(sno);
          rows.push(row);
        }
        const total = typeof res.total === 'number' ? res.total : rows.length;
        if (batch.length === 0 || rows.length >= total) break;
        if (rows.length === before) break;
        page += 1;
      }
      return rows
        .map((row) => ({ sno: String(row.sno ?? ''), name: String(row.name ?? '') }))
        .filter((row) => row.sno);
    },
    enabled: open && canProxy && Boolean(classCode),
    staleTime: 60_000,
  });

  const allPersons = useMemo(
    () => (personsQuery.data ?? []).filter((p) => p.sno !== user?.sno),
    [personsQuery.data, user?.sno],
  );
  const filteredPersons = useMemo(() => {
    const q = personSearch.trim().toLowerCase();
    if (!q) return allPersons;
    return allPersons.filter(
      (p) => p.name.toLowerCase().includes(q) || p.sno.toLowerCase().includes(q),
    );
  }, [allPersons, personSearch]);

  const mutation = useMutation({
    mutationFn: (vars: SubmitVars) => leaveApi.create(classCode, vars.body),
    onSuccess: (_result, vars) => {
      void queryClient.invalidateQueries({ queryKey: leaveKeys.prefix });
      if (vars.batch) {
        // 班长/管理员代请直接落成 approved；班委代请落 officer_approved，仍需班长终审。
        toast.success(
          '已提交',
          canManage
            ? `共 ${vars.personCount} 人 × ${vars.activityCount} 节课，班长代请已直接准假`
            : `共 ${vars.personCount} 人 × ${vars.activityCount} 节课，班委代请已提交，等待班长终审`,
        );
      } else {
        toast.success('请假已提交', '先由班委初审，再由班长终审');
      }
      onOpenChange(false);
    },
    onError: (error) => toast.error('提交失败', errorMessage(error)),
  });

  const validate = (): boolean => {
    const next: FormErrors = {};
    if (pickedIds.length === 0) next.picked = '请至少选择一节要请假的课';
    else if (pickedIds.length > ACTIVITY_MAX) next.picked = `一次最多选择 ${ACTIVITY_MAX} 节课`;
    if (pickedSnos.length > PERSON_MAX) next.persons = `一次最多选择 ${PERSON_MAX} 位同学`;
    const text = reason.trim();
    if (text.length < REASON_MIN) next.reason = `事由至少 ${REASON_MIN} 个字`;
    else if (text.length > REASON_MAX) next.reason = `事由最多 ${REASON_MAX} 个字`;
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = () => {
    if (mutation.isPending || !validate()) return;
    const batch = pickedSnos.length > 0;
    mutation.mutate({
      body: {
        activityIds: pickedIds,
        reason: reason.trim(),
        ...(batch ? { snos: pickedSnos } : {}),
      },
      batch,
      personCount: pickedSnos.length,
      activityCount: pickedIds.length,
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={pickedSnos.length ? `为 ${pickedSnos.length} 位同学请假` : '申请请假'}
      description={
        pickedSnos.length
          ? canManage
            ? '班长/管理员代请会直接准假并保留留痕，请核对同学与课程'
            : '班委代请会在班长终审通过后生效，请核对同学与课程'
          : '提交后进入审批：班委初审 → 班长终审；班长可直接批完两签'
      }
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            取消
          </Button>
          <Button onClick={submit} loading={mutation.isPending} leftIcon={<Send className="size-4" />}>
            提交申请
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {canProxy ? (
          <Field
            label="请假对象"
            error={errors.persons}
            hint={`不选就是给自己请；班委及以上可代同学批量请假，一次最多 ${PERSON_MAX} 位`}
          >
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[160px] flex-1">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle"
                    aria-hidden
                  />
                  <Input
                    value={personSearch}
                    onChange={(e) => setPersonSearch(e.target.value)}
                    placeholder="按姓名或学号筛选同学…"
                    className="h-8 pr-7 pl-8 text-[12.5px]"
                    aria-label="筛选请假同学"
                  />
                  {personSearch ? (
                    <button
                      type="button"
                      onClick={() => setPersonSearch('')}
                      aria-label="清空搜索"
                      className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded text-fg-subtle hover:bg-surface-hover hover:text-fg"
                    >
                      <X className="size-3.5" />
                    </button>
                  ) : null}
                </div>
                <span className="text-[11.5px] tabular-nums text-fg-muted">
                  已选 {pickedSnos.length} / {PERSON_MAX}
                </span>
                {pickedSnos.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11.5px]"
                    onClick={() => setPickedSnos([])}
                  >
                    清空已选
                  </Button>
                ) : null}
              </div>

              <div className="max-h-40 space-y-1 overflow-y-auto rounded-[10px] border border-border bg-surface-2/50 p-2">
                {personsQuery.isLoading ? (
                  <p className="px-2 py-2 text-[12px] text-fg-subtle">正在读取班级花名册…</p>
                ) : allPersons.length === 0 ? (
                  <p className="px-2 py-2 text-[12px] text-fg-subtle">没有其他可选的成员。</p>
                ) : filteredPersons.length === 0 ? (
                  <p className="px-2 py-2 text-[12px] text-fg-subtle">
                    没有匹配「{personSearch.trim()}」的同学。
                  </p>
                ) : (
                  filteredPersons.map((person) => {
                    const checked = pickedSnos.includes(person.sno);
                    return (
                      <label
                        key={person.sno}
                        className={`flex cursor-pointer items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-[13px] ${
                          checked ? 'bg-brand/10 text-fg' : 'text-fg-muted hover:bg-surface'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="size-4 accent-[var(--brand)]"
                          checked={checked}
                          disabled={!checked && pickedSnos.length >= PERSON_MAX}
                          onChange={(event) => {
                            /**
                             * `event.currentTarget` 必须在**处理器里同步读出来**。
                             *
                             * 原来把 `event.currentTarget.checked` 写在 setState 的
                             * 更新函数内部：函数式更新是在 render 阶段才执行的，
                             * 那时事件早已结束、React 把 `currentTarget` 置为 null，
                             * 于是抛 `Cannot read properties of null (reading 'checked')`
                             * —— 整页崩成「页面加载失败」。
                             */
                            const next = event.currentTarget.checked;
                            setPickedSnos((prev) =>
                              next
                                ? [...prev, person.sno]
                                : prev.filter((sno) => sno !== person.sno),
                            );
                            setErrors((prev) => (prev.persons ? { ...prev, persons: undefined } : prev));
                          }}
                        />
                        <span className="min-w-0 flex-1 truncate">{person.name}</span>
                        <span className="shrink-0 font-mono tabular-nums text-[11px] text-fg-subtle">
                          {person.sno}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          </Field>
        ) : null}

        <Field
          label="请假课程"
          required
          error={errors.picked}
          hint={`只列出还没开始的签到；一次最多选择 ${ACTIVITY_MAX} 节，已经开始的课请找班委补假`}
        >
          <div className="max-h-56 space-y-1 overflow-y-auto rounded-[10px] border border-border bg-surface-2/50 p-2">
            {optionsQuery.isLoading ? (
              <p className="px-2 py-3 text-[12px] text-fg-subtle">正在读取今天的课程…</p>
            ) : (optionsQuery.data ?? []).length === 0 ? (
              <p className="px-2 py-3 text-[12px] text-fg-subtle">近期没有可请假的签到活动。</p>
            ) : (
              (optionsQuery.data ?? []).map((option) => {
                const checked = pickedIds.includes(option.id);
                return (
                  <label
                    key={option.id}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-[8px] px-2 py-2 text-[13px] transition-colors ${
                      checked ? 'bg-brand/10 text-fg' : 'text-fg-muted hover:bg-surface'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--brand)]"
                      checked={checked}
                      disabled={!checked && pickedIds.length >= ACTIVITY_MAX}
                      onChange={(event) => {
                        // 同上：先同步取值，再进 setState
                        const next = event.currentTarget.checked;
                        setPickedIds((prev) =>
                          next ? [...prev, option.id] : prev.filter((id) => id !== option.id),
                        );
                        setErrors((prev) => (prev.picked ? { ...prev, picked: undefined } : prev));
                      }}
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{option.title}</span>
                    <span className="shrink-0 tabular-nums text-[11px] text-fg-subtle">
                      {formatDateTime(option.startAt)}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </Field>

        <Field
          label="事由"
          required
          error={errors.reason}
          hint={`${reason.trim().length} / ${REASON_MAX} 字，班委和班长都会看到`}
        >
          <Textarea
            value={reason}
            rows={4}
            maxLength={REASON_MAX}
            onChange={(event) => {
              setReason(event.currentTarget.value);
              setErrors((prev) => (prev.reason ? { ...prev, reason: undefined } : prev));
            }}
            placeholder="例如：发烧 38.5℃，昨晚去校医院开了药，需要休息一天"
            invalid={Boolean(errors.reason)}
          />
        </Field>

        <div className="flex flex-wrap gap-1.5">
          {REASON_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className="h-11 rounded-full border border-border bg-surface px-3 text-[12px] text-fg-muted transition-colors hover:border-border-strong hover:text-fg sm:h-8"
              onClick={() => {
                setReason(preset);
                setErrors((prev) => (prev.reason ? { ...prev, reason: undefined } : prev));
              }}
            >
              {preset}
            </button>
          ))}
        </div>

        <p className="flex items-start gap-1.5 rounded-[10px] border border-border bg-surface-2 px-3 py-2.5 text-[12px] leading-relaxed text-fg-muted">
          <CalendarX className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>同一时段只能有一张未了结的请假单；已有的单子未撤销时，新的时段会提示冲突。</span>
        </p>
      </div>
    </Dialog>
  );
}
