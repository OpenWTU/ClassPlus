import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CalendarPlus,
  CircleAlert,
  LocateFixed,
  MapPin,
  PencilLine,
  QrCode,
  Timer,
  Trophy,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { fieldErrors } from '@/lib/schemas';
import { checkinApi } from './api';
import type { ActivityWritablePayload } from './api';
import { locate } from './geo';
import type { GeoPoint } from './geo';
import { checkinKeys } from './keys';
import {
  ACTIVITY_TYPE_OPTIONS,
  FENCE_RADIUS_MAX,
  FENCE_RADIUS_MIN,
  accuracyHint,
  fromDateTimeLocalValue,
  toDateTimeLocalValue,
} from './meta';
import type { ActivityDetail, ActivityType } from './types';

/** 表单里可勾选的签到方式（`manual` 是班委代签，不是学生侧方式） */
const METHOD_VALUES = ['qr', 'location'] as const;
type Method = (typeof METHOD_VALUES)[number];

/** 勾「定位」但没填半径时的默认值（米）：一间教室 + 走廊，精度差时也够用 */
const DEFAULT_FENCE_RADIUS = '100';

/** 活动用途：签到活动（收签到）/ 纯报名活动（只做报名分组） */
type ActivityKind = 'checkin' | 'signup';

interface FormState {
  kind: ActivityKind;
  title: string;
  description: string;
  type: ActivityType;
  eventPoints: string;
  startAt: string;
  endAt: string;
  windowMin: string;
  allowCheckout: boolean;
  enforceRoster: boolean;
  methods: Method[];
  /** 原活动策略里带「班委代签」——它不在表单里可选，但保存时必须原样保留 */
  manual: boolean;
  fenceLat: string;
  fenceLng: string;
  fenceRadius: string;
}

/** 默认开始时间：下一个 10 分钟整点；结束时间：开始后 60 分钟 */
function defaultTimes(): { startAt: string; endAt: string } {
  const start = new Date();
  start.setSeconds(0, 0);
  start.setMinutes(Math.ceil((start.getMinutes() + 1) / 10) * 10);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  return { startAt: toDateTimeLocalValue(start), endAt: toDateTimeLocalValue(end) };
}

function numberOrNull(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

const isLatitude = (value: number) => value >= -90 && value <= 90;
const isLongitude = (value: number) => value >= -180 && value <= 180;
const isRadius = (value: number) =>
  Number.isInteger(value) && value >= FENCE_RADIUS_MIN && value <= FENCE_RADIUS_MAX;

/** 空值视为「没填」，交给必填的 refine 去报错 */
const latitudeOk = (raw: string) => {
  const value = numberOrNull(raw);
  return value === null || isLatitude(value);
};
const longitudeOk = (raw: string) => {
  const value = numberOrNull(raw);
  return value === null || isLongitude(value);
};
const radiusOk = (raw: string) => {
  const value = numberOrNull(raw);
  return value === null || isRadius(value);
};

type FenceFields = Pick<FormState, 'fenceLat' | 'fenceLng' | 'fenceRadius'>;

/** 从表单洗出一个可提交的围栏；缺项/越界返回 null */
function fenceOf(fields: FenceFields): { lat: number; lng: number; radius: number } | null {
  const lat = numberOrNull(fields.fenceLat);
  const lng = numberOrNull(fields.fenceLng);
  const radius = numberOrNull(fields.fenceRadius);
  if (lat === null || lng === null || radius === null) return null;
  if (!isLatitude(lat) || !isLongitude(lng) || !isRadius(radius)) return null;
  return { lat, lng, radius };
}

const activityFormSchema = z
  .object({
    kind: z.enum(['checkin', 'signup']),
    title: z.string().trim().min(1, '请输入活动标题').max(128, '标题最长 128 字'),
    description: z.string().trim().max(2000, '说明最多 2000 字'),
    type: z.enum(['course', 'selfstudy', 'event']),
    eventPoints: z.coerce
      .number({ invalid_type_error: '请输入计分分值' })
      .int('请输入整数')
      .min(0, '不能小于 0')
      .max(100, '最多 100 分'),
    startAt: z.string().min(1, '请选择开始时间'),
    endAt: z.string().min(1, '请选择结束时间'),
    windowMin: z.coerce
      .number({ invalid_type_error: '请输入签到窗口分钟数' })
      .int('请输入整数')
      .min(1, '至少 1 分钟')
      .max(600, '最多 600 分钟'),
    allowCheckout: z.boolean(),
    enforceRoster: z.boolean(),
    methods: z.array(z.enum(METHOD_VALUES)),
    manual: z.boolean(),
    fenceLat: z.string(),
    fenceLng: z.string(),
    fenceRadius: z.string(),
  })
  /*
    签到方式只在「签到活动」下必填：报名活动整块被隐藏了，
    若仍强制 min(1)，用户先勾签到、取消方式、再切成报名就会卡在一个
    看不见的错误上。
  */
  .refine((value) => value.kind !== 'checkin' || value.methods.length > 0 || value.manual, {
    path: ['methods'],
    message: '至少选择一种签到方式',
  })
  .refine(
    (value) => {
      const start = new Date(value.startAt).getTime();
      const end = new Date(value.endAt).getTime();
      return Number.isFinite(start) && Number.isFinite(end) && end > start;
    },
    { path: ['endAt'], message: '结束时间必须晚于开始时间' },
  )
  .refine(
    (value) =>
      value.kind !== 'checkin' ||
      !value.methods.includes('location') ||
      value.fenceLat.trim().length > 0,
    { path: ['fenceLat'], message: '勾选了「定位」方式，请填写纬度（可点「取当前位置」自动填入）' },
  )
  .refine(
    (value) =>
      value.kind !== 'checkin' ||
      !value.methods.includes('location') ||
      value.fenceLng.trim().length > 0,
    { path: ['fenceLng'], message: '勾选了「定位」方式，请填写经度' },
  )
  .refine(
    (value) =>
      value.kind !== 'checkin' || !value.methods.includes('location') || fenceOf(value) !== null,
    {
      path: ['fenceRadius'],
      message: `勾选了「定位」方式，请填写 ${FENCE_RADIUS_MIN}–${FENCE_RADIUS_MAX} 米半径`,
    },
  )
  .refine((value) => value.kind !== 'checkin' || latitudeOk(value.fenceLat), {
    path: ['fenceLat'],
    message: '纬度需在 -90 到 90 之间',
  })
  .refine((value) => value.kind !== 'checkin' || longitudeOk(value.fenceLng), {
    path: ['fenceLng'],
    message: '经度需在 -180 到 180 之间',
  })
  .refine((value) => value.kind !== 'checkin' || radiusOk(value.fenceRadius), {
    path: ['fenceRadius'],
    message: `半径需为 ${FENCE_RADIUS_MIN}–${FENCE_RADIUS_MAX} 之间的整数`,
  });

type ActivityFormValues = z.infer<typeof activityFormSchema>;

/** 从活动详情（编辑）或空表单（新建）生成初值 */
function buildInitialForm(activity?: ActivityDetail | null, defaultKind: ActivityKind = 'checkin'): FormState {
  const times = defaultTimes();
  if (!activity) {
    return {
      kind: defaultKind,
      title: '',
      description: '',
      /*
        报名活动的类型恒为「活动」。

        上课/自习只在**签到**语境下有意义（它们决定默认分值：课程 0 分、
        自习 +3 分）。报名活动不产生签到积分，让班委在「建报名活动」时选
        「上课」既没有语义也容易以为要关联课表 —— 真实反馈就是这个。
      */
      type: defaultKind === 'signup' ? 'event' : 'course',
      // 新建默认是课程（到场 0 分）；切到自习时由 type 的 onChange 自动带出 +3
      eventPoints: '0',
      startAt: times.startAt,
      endAt: times.endAt,
      windowMin: '15',
      allowCheckout: false,
      enforceRoster: true,
      methods: ['qr'],
      manual: false,
      fenceLat: '',
      fenceLng: '',
      fenceRadius: DEFAULT_FENCE_RADIUS,
    };
  }
  const policy = activity.policy ?? {};
  const rawMethods = policy.methods ?? [];
  const methods = rawMethods.filter((method): method is Method =>
    (METHOD_VALUES as readonly string[]).includes(method),
  );
  return {
    kind: activity.checkinEnabled ? 'checkin' : 'signup',
    title: activity.title,
    description: activity.description ?? '',
    type: activity.type,
    eventPoints: String(activity.scorePolicy?.eventPoints ?? 0),
    startAt: toDateTimeLocalValue(activity.startAt),
    endAt: toDateTimeLocalValue(activity.endAt),
    windowMin: String(policy.windowMin ?? 15),
    allowCheckout: Boolean(policy.allowCheckout),
    // 历史活动可能没写死这个字段：缺省按「限制名单」处理，与新建默认一致
    enforceRoster: policy.enforceRoster !== false,
    // 只有 manual 的活动也要能原样编辑，不能悄悄变成 qr；
    // 历史遗留的 passcode-only 等未知方式仍按旧行为回落为 qr（否则会被空表单卡住）
    methods: methods.length > 0 || rawMethods.includes('manual') ? methods : ['qr'],
    manual: rawMethods.includes('manual'),
    fenceLat: policy.fence ? String(policy.fence.lat) : '',
    fenceLng: policy.fence ? String(policy.fence.lng) : '',
    fenceRadius: policy.fence ? String(policy.fence.radius) : DEFAULT_FENCE_RADIUS,
  };
}

export interface NewActivityDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classCode: string | null;
  /**
   * 传了就是**编辑模式**：表单用它的 `title/description/起止时间/policy/scorePolicy` 预填，
   * 提交走 `PATCH /activities/:id`；不传保持新建（`POST /activities`）。
   */
  activity?: ActivityDetail | null;
  /** 创建成功后跳到详情页（出二维码/发布都在那儿） */
  onCreated?: (activityId: string) => void;
  /** 编辑保存后的回调；不传时复用 `onCreated` */
  onUpdated?: (activityId: string) => void;
  /**
   * 新建时的默认用途。从报名页打开就传 `'signup'`，
   * 免得班委在签到页建完再发现「它不出现在报名页」。
   */
  defaultKind?: ActivityKind;
}

/**
 * 新建 / 编辑活动（双模式）。
 *
 * - 新建：只提交后端 `createActivitySchema` 白名单里的字段，`classCode`/`type` 建时必填；
 * - 编辑：`classCode`/`type` 服务端 PATCH 不接受（zod strip），所以类型选择器置灰；
 * - `checkinPolicy` 走服务端「深一层合并」，未提交的 key 保留旧值（口令不会被顺手清掉）。
 */
export function NewActivityDialog({
  open,
  onOpenChange,
  classCode,
  activity,
  onCreated,
  onUpdated,
  defaultKind = 'checkin',
}: NewActivityDialogProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const isEdit = Boolean(activity);
  const [form, setForm] = useState<FormState>(() => buildInitialForm(activity, defaultKind));
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** 「取当前位置」拿到的精度，只用于展示（提交的是经纬度） */
  const [geo, setGeo] = useState<GeoPoint | null>(null);
  const [locating, setLocating] = useState(false);

  // 每次打开都按当前模式重置：新建拿默认时间，编辑拿活动初值。
  // 用 `id#updatedAt` 做签名，避免父级后台刷新详情时把正在编辑的内容冲掉。
  const signature = useMemo(
    () => (activity ? `${activity.id}#${activity.updatedAt}` : 'create'),
    [activity],
  );
  const initialisedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      initialisedFor.current = null;
      return;
    }
    if (initialisedFor.current === signature) return;
    initialisedFor.current = signature;
    setForm(buildInitialForm(activity, defaultKind));
    setErrors({});
    setGeo(null);
    setLocating(false);
    /**
     * `defaultKind` 必须在依赖里。
     *
     * 它决定「新建时默认套用课程预设还是自习预设」（`buildInitialForm` 的
     * 第二个参数）。漏了它，闭包捕获的是**打开那一刻之前**的 kind：
     * 用户先按「课程」打开、关掉、改成「自习」再打开时，
     * 表单里还是课程的时段和时长 —— 看起来像预设没生效。
     *
     * 加进来不会导致重复初始化：上面 `initialisedFor` 那个签名闸会拦住。
     */
  }, [open, signature, activity, defaultKind]);

  const patch = (next: Partial<FormState>) => {
    setForm((prev) => ({ ...prev, ...next }));
  };

  const toggleMethod = (method: Method) => {
    setForm((prev) => ({
      ...prev,
      methods: prev.methods.includes(method)
        ? prev.methods.filter((item) => item !== method)
        : [...prev.methods, method],
    }));
  };

  const locationOn = form.methods.includes('location');
  /** 编辑已在用围栏的活动：后端不支持「清除围栏」，所以取消定位后仍回传原值 */
  const keepExistingFence = Boolean(activity?.policy?.fence) && !locationOn;

  const fillFromDevice = async () => {
    setLocating(true);
    const result = await locate();
    setLocating(false);
    if (!result.ok) {
      toast.error(result.failure.title, result.failure.message);
      return;
    }
    const { point } = result;
    setGeo(point);
    setForm((prev) => ({
      ...prev,
      fenceLat: point.lat.toFixed(6),
      fenceLng: point.lng.toFixed(6),
      fenceRadius: prev.fenceRadius.trim() ? prev.fenceRadius : DEFAULT_FENCE_RADIUS,
    }));
    setErrors((prev) => {
      const next = { ...prev };
      delete next.fenceLat;
      delete next.fenceLng;
      return next;
    });
    toast.success('已填入当前位置', accuracyHint(point.accuracy));
  };

  const buildPayload = (
    values: ActivityFormValues,
    target: ActivityDetail | null,
  ): ActivityWritablePayload => {
    const start = fromDateTimeLocalValue(values.startAt);
    const end = fromDateTimeLocalValue(values.endAt);
    if (!start || !end) throw new Error('invalid');
    const fence = fenceOf(values);
    return {
      title: values.title,
      // 编辑时清空说明要真的下发空串（后端把 '' 归一成 null），新建时空串等于没写
      ...(target || values.description ? { description: values.description } : {}),
      startAt: start.toISOString(),
      endAt: end.toISOString(),
      /*
        报名活动下发一份最小策略：它不接受任何签到，窗口/口令/围栏都没有意义。
        不下发反而危险——表单里这些字段被隐藏了，留着默认值会写进库里，
        将来把活动改回签到型时就会冒出莫名其妙的口令和围栏。
      */
      checkinPolicy:
        values.kind === 'signup'
          ? { windowMin: 15, methods: ['qr' as const], allowCheckout: false }
          : {
              windowMin: values.windowMin,
              methods: [...values.methods, ...(values.manual ? (['manual'] as const) : [])],
              allowCheckout: values.allowCheckout,
              enforceRoster: values.enforceRoster,
              ...(fence ? { fence } : {}),
            },
      // 报名活动：不启用签到，后端不会为它创建任何签到通道
      checkinEnabled: values.kind === 'checkin',
      scorePolicy: {
        category: target?.type ?? values.type,
        eventPoints: values.eventPoints,
      },
    };
  };

  /**
   * 报名活动隐藏了签到窗口字段，提交时用的是固定策略。
   * 校验前先把这个隐藏字段归一到合法值，避免它在签到模式下被改坏后
   * 切到报名模式时，用户看不见错误、点提交也毫无反应。
   */
  const formForValidation = (values: FormState): FormState =>
    values.kind === 'signup' ? { ...values, windowMin: '15' } : values;

  const mutation = useMutation({
    mutationFn: () => {
      const parsed = activityFormSchema.safeParse(formForValidation(form));
      if (!parsed.success) throw new Error('invalid');
      const payload = buildPayload(parsed.data, activity ?? null);
      if (activity) return checkinApi.updateActivity(activity.id, payload);
      if (!classCode) throw new Error('missing-class');
      return checkinApi.createActivity({
        ...payload,
        classCode,
        type: parsed.data.type,
      });
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      if (activity) {
        void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(activity.id) });
        toast.success('活动已更新', '改动只影响之后的签到，已产生的记录不受影响');
        onOpenChange(false);
        onUpdated?.(saved.id);
        return;
      }
      toast.success(
        form.kind === 'checkin' ? '签到活动已开启' : '报名活动已创建（草稿）',
        form.kind === 'checkin'
          ? '学生现在就能签到；到结束时间 + 窗口后会自动结束'
          : '发布后学生才能在「报名」页报名',
      );
      onOpenChange(false);
      onCreated?.(saved.id);
    },
    onError: (error) => {
      if (error instanceof Error && error.message === 'invalid') return; // 校验已单独提示
      toast.error(errorMessage(error));
    },
  });

  const handleSubmit = () => {
    const parsed = activityFormSchema.safeParse(formForValidation(form));
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      // 报名活动没有签到方式可填，这两个校验只对签到活动生效
      if (form.kind !== 'checkin') return;
      if (locationOn && !fenceOf(form)) {
        toast.error(
          '围栏信息不完整',
          `勾选了「定位」方式，请填写纬度 / 经度 / 半径（${FENCE_RADIUS_MIN}–${FENCE_RADIUS_MAX} 米），或点「取当前位置」自动填入`,
        );
      }
      return;
    }
    if (!activity && !classCode) {
      toast.error('未选择班级工作区，无法创建活动');
      return;
    }
    setErrors({});
    mutation.mutate();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={isEdit ? '编辑活动' : '新建活动'}
      description={
        isEdit
          ? form.kind === 'checkin'
            ? '保存后立即生效；已产生的签到记录不受影响'
            : '保存后立即生效；这个活动不收签到'
          : form.kind === 'checkin'
            ? '创建后为草稿状态，发布后才开始收签到'
            : '创建后为草稿状态，发布后学生才能在「报名」页看到并报名'
      }
      size="lg"
      dismissible={!mutation.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            取消
          </Button>
          <Button
            loading={mutation.isPending}
            leftIcon={
              isEdit ? <PencilLine className="size-4" /> : <CalendarPlus className="size-4" />
            }
            onClick={handleSubmit}
          >
            {isEdit ? '保存修改' : '创建活动'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {isEdit && activity?.status === 'open' ? (
          <div className="flex items-start gap-2 rounded-[10px] border border-warning/40 bg-warning-soft px-3 py-2">
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <p className="text-[12px] text-fg-muted">
              改动只影响之后的签到，不会改动已产生的记录。
            </p>
          </div>
        ) : null}

        {/*
          活动用途：签到 or 纯报名。
          这是「报名活动建不出来」的根因补丁——以前建活动接口没有这个字段，
          所有界面新建的活动都吃 checkinEnabled 默认值 true，于是永远不进报名页。
        */}
        <Field
          label="活动用途"
          required
          hint={
            form.kind === 'checkin'
              ? '收签到：出现在「签到」页，可以扫码/口令/定位打卡'
              : '只报名：出现在「报名」页，建完后去那里建组别；不收签到'
          }
        >
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { value: 'checkin', label: '签到活动', desc: '打卡与考勤' },
                { value: 'signup', label: '报名活动', desc: '只做报名分组' },
              ] as const
            ).map((option) => {
              const active = form.kind === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    patch({
                      kind: option.value,
                      /* 报名活动固定「活动」；切回签到再回到课程默认 */
                      type: option.value === 'signup' ? 'event' : 'course',
                      eventPoints: '0',
                    })
                  }
                  className={cn(
                    'flex flex-col items-start gap-0.5 rounded-[10px] border px-3 py-2.5 text-left transition-colors',
                    active
                      ? 'border-brand bg-brand-soft text-brand'
                      : 'border-border bg-surface text-fg-muted hover:border-brand/40',
                  )}
                >
                  <span className="text-[13px] font-medium">{option.label}</span>
                  <span className="text-[11px] opacity-80">{option.desc}</span>
                </button>
              );
            })}
          </div>
        </Field>

        <Field label="活动标题" required htmlFor="activity-title" error={errors.title}>
          <Input
            id="activity-title"
            value={form.title}
            onChange={(event) => patch({ title: event.target.value })}
            placeholder="例如：周三第 3-4 节 · 数据结构"
            invalid={Boolean(errors.title)}
            maxLength={128}
          />
        </Field>

        <Field
          label="说明"
          htmlFor="activity-description"
          hint="可选，投屏/签到页会给学生看"
          error={errors.description}
        >
          <Textarea
            id="activity-description"
            rows={2}
            value={form.description}
            onChange={(event) => patch({ description: event.target.value })}
            placeholder="例如：带电脑，做第 5 章实验"
            invalid={Boolean(errors.description)}
            maxLength={2000}
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="活动类型"
            required
            hint={
              form.kind === 'signup'
                ? '报名活动固定为「活动」：上课/自习只影响签到默认分值，报名不发积分'
                : isEdit
                  ? '类型创建后不可修改'
                  : undefined
            }
            error={errors.type}
          >
            {form.kind === 'signup' ? (
              /*
                直接不给选择：报名活动只有一种合理类型。
                给三个选项再默认选「活动」，班委会以为其它两个也有用。
              */
              <div className="flex h-11 items-center rounded-[10px] border border-border bg-surface-2 px-3 text-[13px] text-fg-muted sm:h-9">
                活动
              </div>
            ) : (
            <Select
              value={form.type}
              onChange={(event) => {
                const nextType = event.target.value as ActivityType;
                // 切类别会把默认分带过来（自习签到 +3），避免「选了自习却还是 0 分」
                patch({ type: nextType, eventPoints: nextType === 'selfstudy' ? '3' : '0' });
              }}
              options={ACTIVITY_TYPE_OPTIONS}
              disabled={isEdit}
            />
            )}
          </Field>
          <Field
            label="到场分值"
            hint={
              form.kind !== 'checkin'
                ? '报名活动不产生签到积分'
                : form.type === 'selfstudy'
                  ? '自习默认：签到 +3 · 迟到/早退 +1 · 不签到/不签退不扣分'
                  : form.type === 'course'
                    ? '课程默认：到场 0 · 迟到/早退 −10 · 缺勤 −20'
                    : '活动自定义加分；迟到/早退 −10 · 不签到/不签退不扣分'
            }
            error={errors.eventPoints}
          >
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              value={form.eventPoints}
              onChange={(event) => patch({ eventPoints: event.target.value })}
              invalid={Boolean(errors.eventPoints)}
              leftSlot={<Trophy className="size-4" />}
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="开始时间" required htmlFor="activity-start" error={errors.startAt}>
            <Input
              id="activity-start"
              type="datetime-local"
              value={form.startAt}
              onChange={(event) => patch({ startAt: event.target.value })}
              invalid={Boolean(errors.startAt)}
            />
          </Field>
          <Field label="结束时间" required htmlFor="activity-end" error={errors.endAt}>
            <Input
              id="activity-end"
              type="datetime-local"
              value={form.endAt}
              onChange={(event) => patch({ endAt: event.target.value })}
              invalid={Boolean(errors.endAt)}
            />
          </Field>
        </div>

        {/*
          以下整块都是「签到」专属配置：报名活动不需要窗口/签退/名单限制/口令/方式/围栏。
          选「报名活动」时整块隐藏，提交时也不下发这些策略（见 buildPayload）。
        */}
        {form.kind === 'checkin' ? (
          <>
        <Field
          label="签到窗口（分钟）"
          hint="开始前 N 分钟即可签到；开始后 N 分钟内签为「已签到」，之后签为「迟到」"
          error={errors.windowMin}
        >
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            max={600}
            value={form.windowMin}
            onChange={(event) => patch({ windowMin: event.target.value })}
            invalid={Boolean(errors.windowMin)}
            leftSlot={<Timer className="size-4" />}
          />
        </Field>

        <ToggleRow
          label="允许签退"
          description="开启后学生才能签退，用于记录提前离场"
          checked={form.allowCheckout}
          onChange={(next) => patch({ allowCheckout: next })}
        />

        <ToggleRow
          label="名单限制"
          description="只允许本班在册成员签到"
          checked={form.enforceRoster}
          onChange={(next) => patch({ enforceRoster: next })}
        />

        <Field label="签到方式" required error={errors.methods}>
          <div className="flex flex-wrap gap-2">
            <MethodChip
              active={form.methods.includes('qr')}
              icon={<QrCode className="size-4" />}
              label="二维码"
              onClick={() => toggleMethod('qr')}
            />
            <MethodChip
              active={locationOn}
              icon={<MapPin className="size-4" />}
              label="定位"
              onClick={() => toggleMethod('location')}
            />
          </div>
          {form.manual ? (
            <p className="mt-1.5 text-[11px] text-fg-subtle">
              原活动还包含「班委代签」方式，保存时会原样保留。
            </p>
          ) : null}
        </Field>

        {locationOn ? (
          <div className="space-y-3 rounded-[10px] border border-border bg-surface-2/60 p-3">
            <div className="flex items-start gap-2">
              <LocateFixed className="mt-0.5 size-4 shrink-0 text-fg-subtle" aria-hidden />
              <p className="text-[12px] text-fg-muted">
                围栏：学生必须在这个圆内才能定位签到（服务端按坐标判定，越界会拒绝）。
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="纬度" htmlFor="activity-fence-lat" error={errors.fenceLat}>
                <Input
                  id="activity-fence-lat"
                  type="number"
                  inputMode="decimal"
                  step="0.000001"
                  min={-90}
                  max={90}
                  value={form.fenceLat}
                  onChange={(event) => patch({ fenceLat: event.target.value })}
                  invalid={Boolean(errors.fenceLat)}
                  placeholder="31.230416"
                />
              </Field>
              <Field label="经度" htmlFor="activity-fence-lng" error={errors.fenceLng}>
                <Input
                  id="activity-fence-lng"
                  type="number"
                  inputMode="decimal"
                  step="0.000001"
                  min={-180}
                  max={180}
                  value={form.fenceLng}
                  onChange={(event) => patch({ fenceLng: event.target.value })}
                  invalid={Boolean(errors.fenceLng)}
                  placeholder="121.473701"
                />
              </Field>
              <Field
                label="半径（米）"
                htmlFor="activity-fence-radius"
                hint={`${FENCE_RADIUS_MIN}–${FENCE_RADIUS_MAX}`}
                error={errors.fenceRadius}
              >
                <Input
                  id="activity-fence-radius"
                  type="number"
                  inputMode="numeric"
                  min={FENCE_RADIUS_MIN}
                  max={FENCE_RADIUS_MAX}
                  value={form.fenceRadius}
                  onChange={(event) => patch({ fenceRadius: event.target.value })}
                  invalid={Boolean(errors.fenceRadius)}
                />
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={locating}
                leftIcon={<LocateFixed className="size-4" />}
                onClick={() => void fillFromDevice()}
              >
                取当前位置
              </Button>
              {geo ? (
                <span className="text-[12px] text-fg-subtle">
                  已取到 {geo.lat.toFixed(6)}, {geo.lng.toFixed(6)} · 精度 ±{geo.accuracy} 米
                </span>
              ) : (
                <span className="text-[12px] text-fg-subtle">
                  需要在 HTTPS 下并允许定位权限
                </span>
              )}
            </div>

            {geo ? <p className="text-[12px] text-fg-subtle">{accuracyHint(geo.accuracy)}</p> : null}
          </div>
        ) : keepExistingFence ? (
          <p className="text-[12px] text-fg-subtle">
            该活动已设置围栏，取消「定位」后围栏坐标仍会保留（后端暂不支持清除围栏）。
          </p>
        ) : null}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

/** 开关行：沿用设置页 `<button role="switch">` 的样式与 44px 触控高 */
function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex min-h-[44px] w-full items-start justify-between gap-3 rounded-[10px] border border-border bg-surface px-3 py-2 text-left transition-colors hover:bg-surface-hover"
    >
      <span className="min-w-0">
        <span className="block text-[13px] font-medium text-fg">{label}</span>
        <span className="mt-0.5 block text-[12px] text-fg-subtle">{description}</span>
      </span>
      <span
        className={cn(
          'relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors',
          checked ? 'bg-brand' : 'border border-border bg-surface-2',
        )}
        aria-hidden
      >
        <span
          className={cn(
            'absolute top-0.5 size-5 rounded-full bg-surface shadow-card transition-all',
            checked ? 'left-[1.375rem]' : 'left-0.5',
          )}
        />
      </span>
    </button>
  );
}

function MethodChip({
  active,
  icon,
  label,
  onClick,
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        // 触控区域 ≥44px（h-11）
        'inline-flex h-11 items-center gap-1.5 rounded-[10px] border px-3 text-[13px] font-medium transition-colors',
        active
          ? 'border-brand bg-brand-soft text-brand'
          : 'border-border text-fg-muted hover:border-border-strong hover:text-fg',
      )}
    >
      {icon}
      {label}
    </button>
  );
}
