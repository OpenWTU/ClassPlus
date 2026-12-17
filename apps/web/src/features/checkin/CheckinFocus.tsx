/**
 * 学生视角的签到「结论屏」—— 一屏一个结论，至多一个主按钮。
 *
 * 形态由 `useCheckinFocus()` 给出的 `phase` 决定（15 个态覆盖设计规格的 signinStates）。
 * 这里刻意**不**渲染：活动卡网格、搜索框、筛选 pill、已签到 N/M 进度条、5 张统计卡、
 * 我的签到整块、页头扫码/新建按钮 —— 它们要么进折叠区，要么属于班委视图。
 */

import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  CalendarCheck,
  Camera,
  CircleCheck,
  CircleAlert,
  ClipboardCheck,
  Clock,
  Hash,
  LocateFixed,
  MapPin,
  MapPinOff,
  MoonStar,
  QrCode,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useClassCode } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { MyRecordsFold, OtherActivitiesFold } from './CheckinFolds';
import { checkinApi } from './api';
import { checkinKeys } from './keys';
import { OverrideRequestDialog } from './OverrideRequestDialog';
import { NextStrip } from './NextStrip';
import { StatusCard } from './StatusCard';
import { ScanCheckinDialog } from './ScanCheckinDialog';
import { formatDistance } from './geo';
import { DEAD_STATUSES, formatCountdown } from './meta';
import { useCheckinFocus } from './useCheckinFocus';

/* -------------------------------------------------------------------------- */
/* 小组件                                                                      */
/* -------------------------------------------------------------------------- */

const INDETERMINATE_CSS = `
@keyframes cp-focus-indeterminate {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(330%); }
}
`;

/** indeterminate 细条：只在 resolving / signing 出现，且整屏最多一根 */
function IndeterminateBar({ className }: { className?: string }) {
  return (
    <div
      className={cn('relative h-[3px] w-full overflow-hidden rounded-full bg-surface-2', className)}
      role="progressbar"
      aria-valuetext="处理中"
    >
      <style>{INDETERMINATE_CSS}</style>
      <div className="h-full w-1/3 rounded-full bg-brand/70 motion-safe:animate-[cp-focus-indeterminate_1.1s_ease-in-out_infinite]" />
    </div>
  );
}

function TextLink({
  children,
  onClick,
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex min-h-11 items-center text-[12px] font-medium text-brand underline-offset-4',
        'transition-opacity duration-150 hover:underline hover:opacity-90',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg',
        className,
      )}
    >
      {children}
    </button>
  );
}

/**
 * 按住才触发（不是普通点击）：定位卡住时给一条可自救的路，同时避免误触。
 * 也接受键盘 Enter/空格 —— 无障碍优先于「必须按住」的字面要求。
 */
function HoldToRetry({ onTrigger, holdMs = 600 }: { onTrigger: () => void; holdMs?: number }) {
  const timer = useRef<number | null>(null);
  const [holding, setHolding] = useState(false);

  const clear = useCallback(() => {
    if (timer.current != null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    setHolding(false);
  }, []);

  useEffect(() => () => clear(), [clear]);

  const start = () => {
    if (timer.current != null) return;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setHolding(false);
      onTrigger();
    }, holdMs);
  };

  return (
    <button
      type="button"
      onPointerDown={start}
      onPointerUp={clear}
      onPointerLeave={clear}
      onPointerCancel={clear}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onTrigger();
        }
      }}
      className={cn(
        'inline-flex min-h-11 items-center text-[12px] font-medium text-fg-muted underline-offset-4',
        'transition-colors duration-150 hover:text-fg',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
        holding && 'text-brand',
      )}
    >
      超过 8 秒按住这里手动重试
    </button>
  );
}

/** 三阶段清单：当前项实心，其余只是灰点 */
function LocatingSteps({ active }: { active: number }) {
  const steps = ['取 GPS 坐标', '核对教室范围', '提交签到'];
  return (
    <ol className="space-y-2">
      {steps.map((label, index) => {
        const done = index < active;
        const current = index === active;
        return (
          <li key={label} className="flex items-center gap-2 text-[13px]">
            <span
              className={cn(
                'size-2 shrink-0 rounded-full',
                done ? 'bg-success' : current ? 'bg-brand' : 'bg-border-strong',
              )}
              aria-hidden
            />
            <span
              className={cn(
                current ? 'font-medium text-fg' : done ? 'text-fg-muted' : 'text-fg-subtle',
              )}
            >
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/* -------------------------------------------------------------------------- */
/* 结论文案                                                                    */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* 主组件                                                                      */
/* -------------------------------------------------------------------------- */

export interface CheckinHomeProps {
  /** 班委在「我的签到」段里用：隐藏 PageStrip，紧凑排版 */
  embedded?: boolean;
  /** `?all=1`：其它活动折叠区初始展开 */
  forceAll?: boolean;
  /** PageStrip 右侧：班委传 Segmented，学生留空走默认上下文 */
  headerRight?: ReactNode;
  /** PageStrip 右侧默认上下文（日期 · 班级） */
  stripContext?: string;
  className?: string;
}

export function CheckinHome({
  embedded = false,
  forceAll = false,
  headerRight,
  stripContext,
  className,
}: CheckinHomeProps) {
  const classCode = useClassCode();
  const [scanOpen, setScanOpen] = useState(false);
  const [scanDirection, setScanDirection] = useState<'in' | 'out'>('in');
  const openScan = useCallback((dir: 'in' | 'out') => {
    setScanDirection(dir);
    setScanOpen(true);
  }, []);
  const focus = useCheckinFocus({ onNeedQr: openScan });

  const [allOpen, setAllOpen] = useState(forceAll);
  const [skipped, setSkipped] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideReason, setOverrideReason] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (forceAll) setAllOpen(true);
  }, [forceAll]);

  // 换活动就把「跳过」这类局部选择清掉
  useEffect(() => {
    setSkipped(false);
  }, [focus.item?.activityId]);

  /** 补哪一侧：默认补签到；「忘扫签退」走 out */
  const [overrideDirection, setOverrideDirection] = useState<'in' | 'out'>('in');
  const openOverride = (reason?: string, dir: 'in' | 'out' = 'in') => {
    setOverrideDirection(dir);
    setOverrideReason(reason);
    setOverrideOpen(true);
  };

  const item = focus.item;
  const { phase } = focus;
  /** 活动是否开了签退：没开的就不该出现「申请补签退」 */
  const allowCheckout = Boolean(focus.detail?.policy?.allowCheckout);

  /**
   * 「下一场」用的活动列表 —— 与折叠区共用同一个 query key，命中缓存，不会多打一次请求。
   * 快照只包含 `status=open` 的活动，所以「现在没有要签的到」时还得从这里找下一场。
   */
  const upcoming = useQuery({
    queryKey: [...checkinKeys.list(classCode, undefined), ''] as const,
    queryFn: () => checkinApi.listActivities({ classCode: classCode ?? undefined, size: 100 }),
    enabled: Boolean(classCode) && (phase === 'nothing' || phase === 'waiting'),
  });

  const nextUp = useMemo(() => {
    const now = Date.now();
    const rows = upcoming.data?.items ?? [];
    return (
      rows
        .filter(
          (row) =>
            !DEAD_STATUSES.includes(row.status) && new Date(row.startAt).getTime() > now - 60_000,
        )
        .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime())[0] ?? null
    );
  }, [upcoming.data]);

  const foldLabel = (() => {
    if (phase === 'nothing') return '看看全部活动';
    if (focus.otherActiveCount > 0) return `另有 ${focus.otherActiveCount} 个在签到中 ›`;
    return undefined;
  })();

  /* ------------------------------------------------------------ 结论文案 */

  const nextRow = nextUp ?? (focus.nextItem
    ? { title: focus.nextItem.title, startAt: focus.nextItem.startAt }
    : null);


  const body = (() => {
    switch (phase) {
      case 'resolving':
        // 300ms 内什么都不画（只是占位高度），避免快网下闪一下骨架
        if (!focus.slowResolving) return <div className="h-10" />;
        return (
          <div className="space-y-4">
            <p className="text-[12px] text-fg-subtle">正在确认你要签的是哪一个…</p>
            <IndeterminateBar />
          </div>
        );

      case 'idle':
        return (
          <StatusCard
            tone="brand"
            icon={focus.methods.includes('qr') ? QrCode : focus.methods.includes('passcode') ? Hash : LocateFixed}
            label="现在可以签到"
            result={item?.title ?? ''}
            numeric={false}
            context={[
              focus.methodsText,
              focus.remainingMs != null ? `还剩 ${formatCountdown(focus.remainingMs)} 关闭` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            actions={
              <Button
                block
                className="h-12 text-[15px]"
                leftIcon={<CalendarCheck className="size-4" />}
                loading={focus.isPending}
                onClick={() => {
                  if (focus.methods.includes('qr')) {
                    openScan('in');
                    return;
                  }
                  focus.requestLocation();
                }}
              >
                我要签到
              </Button>
            }
          />
        );

      case 'waiting':
        return (
          <StatusCard
            tone="neutral"
            icon={Clock}
            label="还没到签到时间"
            result={focus.openInMs != null ? formatCountdown(focus.openInMs) : undefined}
            numeric
            context={[
              item?.title ?? null,
              `${focus.openAtText} 开放${
                focus.startAtText && focus.openAtText !== focus.startAtText ? ` · ${focus.startAtText} 开始` : ''
              }`,
            ]
              .filter(Boolean)
              .join(' · ')}
            actions={
              <div className="text-center">
                <TextLink onClick={() => setAllOpen(true)}>先看看其它活动 ›</TextLink>
              </div>
            }
          />
        );

      case 'needs-permission':
        if (skipped) {
          return (
            <div className="space-y-2">
              <p className="text-[17px] font-semibold text-fg">这次先不签</p>
              <p className="text-[12px] text-fg-subtle">
                {item?.title} · 想签的时候回来点一下就行
              </p>
              <TextLink onClick={() => setSkipped(false)}>还是签吧 ›</TextLink>
            </div>
          );
        }
        return (
          <Card className="space-y-2">
            <h2 className="text-[17px] font-semibold text-fg">这次签到要看位置</h2>
            <p className="text-[13px] leading-relaxed text-fg-muted">
              教室 {focus.radiusText ?? '范围内'} 内算到场，只在你点这个按钮时取一次坐标。
            </p>
            <p className="text-[12px] text-fg-subtle">浏览器会弹一次授权，选「允许」。</p>
            <div className="space-y-1 pt-3">
              <Button
                block
                className="h-12 text-[15px]"
                leftIcon={<MapPin className="size-4" />}
                onClick={focus.requestLocation}
              >
                允许定位并签到
              </Button>
              <TextLink onClick={() => setSkipped(true)}>先不签</TextLink>
            </div>
          </Card>
        );

      case 'locating':
        return (
          <div className="space-y-4">
            <p className="text-[15px] font-semibold text-fg">
              {focus.geoFailure ? '正在重新获取位置…' : '正在获取位置…'}
            </p>
            <LocatingSteps active={0} />
            <Button block className="h-12 text-[15px]" loading disabled>
              正在获取位置…
            </Button>
            {focus.locatingLong ? <HoldToRetry onTrigger={focus.retryLocate} /> : null}
          </div>
        );

      case 'signing':
        return (
          <div className="space-y-4">
            <p className="text-[15px] font-semibold text-fg">正在为你签到…</p>
            <IndeterminateBar />
          </div>
        );

      case 'done':
      case 'done-out': {
        const out = phase === 'done-out';
        const late = !out && focus.status === 'late';
        // 状态词只写「发生了什么」，时间留给 40px 主结果位，避免同一句里出现两遍
        const stateLabel = out
          ? '已签退'
          : focus.duplicated
            ? '你已经签过了'
            : '已签到';
        const detailLine = [
          focus.methodText,
          focus.distText ? `距教室 ${focus.distText}` : null,
        ]
          .filter(Boolean)
          .join(' · ');

        const ctxLine = [
          item?.title ?? null,
          detailLine || null,
          out
            // 用实际签到时刻，不是活动开始时间（迟到的人两者差很多）
            ? `${focus.checkedInText ? `签到 ${focus.checkedInText}` : '已签到'} · 签退 ${focus.checkedAtText ?? '—'}`
            : null,
          late ? '本次记为迟到，已计入考勤' : null,
        ]
          .filter(Boolean)
          .join(' · ');

        return (
          <StatusCard
            tone={out ? 'accent' : late ? 'warning' : 'success'}
            icon={out ? CalendarCheck : late ? Clock : CircleCheck}
            label={stateLabel}
            result={focus.compact ? undefined : (focus.checkedAtText ?? '—')}
            numeric
            context={ctxLine}
            actions={
              <div className="space-y-2">
                {!out && focus.canCheckout ? (
                  <Button block className="h-12 text-[15px]" onClick={focus.checkout}>
                    签退
                  </Button>
                ) : null}
                <div className="flex flex-wrap items-center justify-center gap-x-4">
                  {item ? (
                    <Link
                      to="/checkin/$activityId"
                      params={{ activityId: item.activityId }}
                      className="inline-flex min-h-11 items-center text-[12px] font-medium text-brand underline-offset-4 hover:underline"
                    >
                      看明细 <ArrowRight className="ml-0.5 size-3.5" aria-hidden />
                    </Link>
                  ) : null}
                  {/*
                    已经签到过，就不该再出现「申请补签」—— 补签是给「没签到」的人用的，
                    对已签到的人它只会误导（点进去还会被后端回 already_recorded）。

                    这里只留一种自助：签退结束之后还没签退 → 忘扫签退。
                    条件用 `item.phase === 'ended'`（活动整体结束）而不是「当前不能签退」，
                    后者在签退窗口还没开时也成立，会把正常流程说成「忘扫」。
                    （注意不能用 `focus.phase`：那是卡片态 done/needs-qr，不是活动相位。）
                  */}
                  {!out && allowCheckout && item?.phase === 'ended' ? (
                    <TextLink onClick={() => openOverride('走的时候忘了扫签退，请班委补签退', 'out')}>
                      忘扫签退？申请补签退
                    </TextLink>
                  ) : null}
                </div>
              </div>
            }
          />
        );
      }

      case 'needs-qr':
        return (
          <StatusCard
            tone="brand"
            icon={QrCode}
            label="扫码签到"
            result={item?.title ?? ''}
            numeric={false}
            context={[
              // qr+location 双开时坐标已经拿到了，但服务端两样都要，扫这一下不能省
              focus.credential === 'qr+location'
                ? '定位已就绪，还差扫这一下（两项都要）'
                : '让班委投屏二维码，对准即可',
              focus.remainingMs != null ? `还剩 ${formatCountdown(focus.remainingMs)} 关闭` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            actions={
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => openScan('in')}
                  className={cn(
                    'flex h-14 w-full items-center justify-center gap-2',
                    // 补齐 primary 变体的阴影：其余按钮都有，唯独这颗大 CTA 漏了，
                    // 并排看会觉得它「浮不起来」。
                    'rounded-[10px] bg-brand text-[15px] font-semibold text-brand-fg',
                    'shadow-[0_1px_2px_hsl(221_83%_45%/0.28)]',
                    'transition-transform duration-150 active:scale-[0.99]',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 focus-visible:ring-offset-2',
                  )}
                >
                  <Camera className="size-5" aria-hidden />
                  打开相机
                </button>
                <div className="flex flex-wrap items-center justify-center gap-x-4">
                  <TextLink onClick={() => openOverride('扫不了码，请班委代签')}>申请补签</TextLink>
                </div>
              </div>
            }
          />
        );

      case 'manual':
        return (
          <StatusCard
            tone="neutral"
            icon={ClipboardCheck}
            label="本节由班委点名"
            result={focus.checkedAtText ? `已代签 ${focus.checkedAtText}` : undefined}
            numeric={false}
            context={[item?.title ?? null, focus.checkedAtText ? null : (focus.reason ?? '还没点到你'), '你不用在手机上操作。']
              .filter(Boolean)
              .join(' · ')}
            actions={
              <div className="text-center">
                <TextLink onClick={() => openOverride('点名有误，请班委核对')}>点名有误？申请补签</TextLink>
              </div>
            }
          />
        );

      case 'outside-fence':
        return (
          <StatusCard
            tone="danger"
            icon={MapPinOff}
            label="你在围栏外"
            result={focus.distText ? `距 ${focus.distText}` : undefined}
            numeric
            context={`需在 ${focus.radiusText ?? formatDistance(focus.fenceRadius)} 内 · 判定以服务器坐标为准，室内漂移很常见；走到教室范围内再试`}
            actions={
              <div className="space-y-2">
                <Button block className="h-12 text-[15px]" leftIcon={<MapPin className="size-4" />} onClick={focus.retryLocate}>
                  重新定位
                </Button>
                <Button variant="outline" block className="h-12" onClick={() => openOverride('定位在围栏外，申请补签')}>
                  申请补签
                </Button>
                <div className="text-center">
                  <TextLink onClick={() => openOverride('手机定位不可用，请班委代签')}>让班委代签</TextLink>
                </div>
              </div>
            }
          />
        );

      case 'nothing':
        return (
          <StatusCard
            tone="neutral"
            icon={MoonStar}
            label="现在没有要签的到"
            context={
              nextRow ? `下一场 ${nextRow.title} · ${timeOf(nextRow.startAt)}` : '今天没有安排签到的活动'
            }
          />
        );

      /*
        已批假：明确告诉他"不用签"，而不是什么都不显示。
        这也解释了为什么本节没有签到按钮。
      */
      case 'on-leave':
        return (
          <StatusCard
            icon={CalendarCheck}
            tone="success"
            label="本节已请假"
            context={[item?.title ?? null, '假已批，不算缺勤，也不用签到'].filter(Boolean).join(' · ')}
            actions={
              <div className="text-center">
                <TextLink onClick={() => openOverride('这节的假批得不对，请班委核对')}>这节的假不对</TextLink>
              </div>
            }
          />
        );

      case 'closed':
        return (
          <StatusCard
            tone="neutral"
            icon={CircleCheck}
            label="签到已关闭"
            context={[
              focus.endAtText ? `${focus.endAtText} 已结束` : (focus.notice?.message ?? '通道已关闭'),
              item?.title ?? null,
            ]
              .filter(Boolean)
              .join(' · ')}
            actions={
              /*
                没签到、通道也关了 —— 这才是「申请补签」真正该出现的地方
                （原来它挂在「已签到」卡上，对已签到的人毫无意义）。
                再给一条「记录有误」的入口，方便确实到过场但被判缺勤的人申诉。
              */
              <div className="flex flex-wrap items-center justify-center gap-x-4">
                <TextLink onClick={() => openOverride('人在现场但没签上，请班委补签')}>
                  申请补签
                </TextLink>
                <TextLink onClick={() => openOverride('这条记录有误，请班委核对')}>
                  记录有误？
                </TextLink>
              </div>
            }
          />
        );

      case 'error':
        return (
          <StatusCard
            tone="warning"
            icon={CircleAlert}
            label={focus.notice?.title ?? '签到没提交成功'}
            context={focus.notice?.message ?? '稍后再试一次。'}
            actions={
              <div className="space-y-2">
                <Button block className="h-12 text-[15px]" onClick={focus.retry}>
                  重试
                </Button>
                {focus.retryCount >= 3 ? (
                  <div className="text-center">
                    <TextLink onClick={() => openOverride('一直提交失败，请班委代签')}>让班委代签</TextLink>
                  </div>
                ) : null}
              </div>
            }
          />
        );

      default:
        return null;
    }
  })();

  return (
    <div className={cn('mx-auto w-full max-w-2xl', className)}>
      {/*
        构件 2 · PageStrip：极简页的「头」。
        只占 40px：页面名 + 右侧一行上下文，够让人知道站在哪，又不会变回被简化掉的大页头。
        班委视角右侧换成 Segmented（由父级传入 headerRight）。
      */}
      {!embedded ? (
        <div className="flex h-10 items-end justify-between border-b border-border pb-2">
          <h1 className="text-[15px] font-semibold text-fg">签到</h1>
          {headerRight ?? <span className="text-[11px] text-fg-subtle">{stripContext}</span>}
        </div>
      ) : null}

      {/* 状态卡：按设计 §三 从 pt-6 起，居中感由卡片自身完成，不再用 18vh 硬留白 */}
      <div className={cn('mx-auto w-full max-w-md', embedded ? 'mt-2' : 'mt-4')}>
        <div
          key={phase}
          className={
            phase === 'done' || phase === 'done-out' ? 'animate-pop-in' : 'animate-fade-in'
          }
        >
          {body}
        </div>
      </div>

      {/* 构件 4 · NextStrip：结论与折叠区之间的「接下来」，补上叙事尾巴 */}
      {!embedded && (phase === 'done' || phase === 'done-out' || phase === 'nothing') ? (
        <div className="mx-auto mt-3 w-full max-w-md">
          <NextStrip
            title={nextRow?.title ?? null}
            detail={nextRow ? `${timeOf(nextRow.startAt)} 开始` : null}
          />
        </div>
      ) : null}

      {/* 折叠区 */}
      <div className="mx-auto w-full max-w-md space-y-3 pb-8 pt-6 sm:max-w-xl">
        <OtherActivitiesFold
          classCode={classCode}
          label={foldLabel}
          open={allOpen}
          onOpenChange={setAllOpen}
        />
        <MyRecordsFold classCode={classCode} />
      </div>

      <ScanCheckinDialog
        open={scanOpen}
        onOpenChange={setScanOpen}
        activityId={item?.activityId ?? null}
        activityTitle={item?.title ?? null}
        direction={scanDirection}
        location={focus.point}
        onSuccess={() => setScanOpen(false)}
      />

      <OverrideRequestDialog
        open={overrideOpen}
        onOpenChange={setOverrideOpen}
        activityId={item?.activityId ?? ''}
        activityTitle={item?.title ?? null}
        defaultReason={overrideReason}
        direction={overrideDirection}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 工具                                                                        */
/* -------------------------------------------------------------------------- */

function timeOf(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
