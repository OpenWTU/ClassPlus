/**
 * 右侧统计区：活动标题 / 时间段 / 到场人数大字 / 进度条 / 状态分布。
 *
 * 口径（与契约第 3 节的统计描述一致）：
 *  - 「到场」= `present + late`（人确实到了，迟到也是到）
 *  - 分布条按 5 个状态分开显示，其中 `pending`（待审）与 `leave`（请假）单列，
 *    `revoked`（作废）不占分布条，只在下面用小字提示
 *  - 「未到」人数一定显示；`absentNames` 有就渲染成 chips，没有就留空（扩展位）
 *  - 「未签退」只在后端给了 `outMissing > 0` 时出现，避免凭 `total - out` 猜出假数字
 */

import type { LiveStats, LiveCheckoutStats } from './types';
import { formatSlot } from './format';
import type { LivePhase } from './types';

export interface LiveStatsPanelProps {
  title: string;
  startAt: string;
  endAt: string;
  phase: LivePhase;
  stats: LiveStats;
  /** 签退维度：大屏要同时呈现「到了」和「走了」 */
  checkout: LiveCheckoutStats;
}

const PHASE_META: Record<LivePhase, { label: string; color: string }> = {
  before: { label: '未开始', color: '#94A3B8' },
  checkin: { label: '签到中', color: '#34D399' },
  late: { label: '迟到窗口', color: '#FBBF24' },
  checkout: { label: '签退中', color: '#38BDF8' },
  ended: { label: '已结束', color: '#94A3B8' },
};

interface DistItem {
  key: string;
  label: string;
  value: number;
  color: string;
}

export function LiveStatsPanel({ title, startAt, endAt, phase, stats, checkout }: LiveStatsPanelProps) {
  const arrived = stats.present + stats.late;
  const total = stats.total > 0 ? stats.total : arrived;
  const pct = total > 0 ? Math.min(100, Math.round((arrived / total) * 100)) : 0;
  const phaseMeta = PHASE_META[phase];

  const dist: DistItem[] = [
    { key: 'present', label: '已到', value: stats.present, color: '#34D399' },
    { key: 'late', label: '迟到', value: stats.late, color: '#FBBF24' },
    { key: 'pending', label: '待审', value: stats.pending, color: '#A78BFA' },
    { key: 'leave', label: '请假', value: stats.leave, color: '#94A3B8' },
  ];

  return (
    /*
      右栏必须能自己滚：父级 section 是 overflow-hidden，而这里原来 shrink-0，
      矮投影（1024×768 / 1280×720）+ 两行标题 + 缺勤 chips 时，
      底部「状态分布 / 未到」会被静默裁掉，且滚不动。
    */
    <div className="flex min-h-0 shrink-0 flex-col gap-[1.8vh] overflow-y-auto">
      {/* 标题 + 相位 */}
      <div>
        <div className="flex items-center gap-2">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[clamp(11px,0.85vw,13px)] font-medium"
            style={{ background: `${phaseMeta.color}1f`, color: phaseMeta.color }}
          >
            <span
              className="size-1.5 rounded-full"
              style={{ background: phaseMeta.color, animation: 'cp-live-blink 1.8s ease-in-out infinite' }}
            />
            {phaseMeta.label}
          </span>
          <span className="text-[clamp(12px,1vw,15px)] tabular-nums text-white/45">
            {formatSlot(startAt, endAt)}
          </span>
        </div>
        <h1
          className="mt-3 font-semibold leading-[1.15] tracking-tight text-white"
          style={{ fontSize: 'clamp(24px, 2.9vw, 46px)' }}
        >
          {title}
        </h1>
      </div>

      {/* 到场人数：右侧 40% 的主角 */}
      <div>
        <div className="flex items-baseline gap-3">
          <span
            className="font-semibold leading-none tabular-nums text-white"
            style={{ fontSize: 'clamp(64px, 9vw, 148px)', letterSpacing: '-0.03em' }}
          >
            {arrived}
          </span>
          <span
            className="font-medium leading-none tabular-nums text-white/35"
            style={{ fontSize: 'clamp(26px, 3.4vw, 52px)' }}
          >
            / {total}
          </span>
        </div>
        <p className="mt-2 text-[clamp(13px,1.1vw,17px)] text-white/50">
          到场人数
          <span className="mx-1.5 text-white/25">·</span>
          已到 {stats.present}
          {stats.late > 0 ? ` · 迟到 ${stats.late}` : ''}
          {stats.out > 0 ? ` · 已签退 ${stats.out}` : ''}
        </p>

        {/* 进度条 */}
        <div className="mt-3">
          <div className="h-[12px] w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full transition-[width] duration-700 ease-out"
              style={{
                width: `${pct}%`,
                background: 'linear-gradient(90deg, #22D3EE 0%, #34D399 100%)',
              }}
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[clamp(11px,0.85vw,13px)] tabular-nums text-white/40">
            <span>签到率 {pct}%</span>
            <span>
              剩余 {Math.max(0, total - arrived)} 人
            </span>
          </div>
        </div>
      </div>

      {/* 签退维度：只有开通签退的活动才显示，否则空着一行很怪 */}
      {checkout.out + checkout.missing > 0 ? (
        <div>
          <p className="mb-1.5 text-[clamp(11px,0.85vw,13px)] font-medium text-white/45">签退</p>
          <div className="grid grid-cols-3 gap-2">
            {[
              { key: 'out', label: '已签退', value: checkout.out, color: '#34D399' },
              { key: 'missing', label: '未签退', value: checkout.missing, color: '#F59E0B' },
              { key: 'early', label: '早退', value: checkout.early, color: '#38BDF8' },
            ].map((item) => (
              <div
                key={item.key}
                className="rounded-[14px] border border-white/10 bg-white/[0.045] px-2 py-2 text-center"
              >
                <div
                  className="font-semibold leading-none tabular-nums"
                  style={{ fontSize: 'clamp(20px, 2.2vw, 32px)', color: item.color }}
                >
                  {item.value}
                </div>
                <div className="mt-1 text-[clamp(10px,0.8vw,12px)] text-white/45">{item.label}</div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* 状态分布 */}
      <div className="grid grid-cols-4 gap-2">
        {dist.map((item) => (
          <div
            key={item.key}
            className="rounded-[14px] border border-white/10 bg-white/[0.045] px-2 py-2.5 text-center"
          >
            <div
              className="mx-auto mb-1.5 h-[3px] w-7 rounded-full"
              style={{ background: item.color, opacity: item.value > 0 ? 1 : 0.35 }}
            />
            <div
              className="font-semibold leading-none tabular-nums"
              style={{ fontSize: 'clamp(20px, 2vw, 32px)', color: item.value > 0 ? item.color : 'rgba(255,255,255,0.3)' }}
            >
              {item.value}
            </div>
            <div className="mt-1 text-[clamp(10px,0.8vw,12px)] text-white/45">{item.label}</div>
          </div>
        ))}
      </div>

      {/* 未到 / 未签退：人数常显，名单是扩展位 */}
      <div className="rounded-[14px] border border-white/10 bg-white/[0.035] px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[clamp(11px,0.9vw,14px)] text-white/55">
          <span className="inline-flex items-baseline gap-1.5">
            <span className="size-1.5 self-center rounded-full bg-slate-500" aria-hidden />
            未到
            <b className="font-semibold tabular-nums text-white/85" style={{ fontSize: 'clamp(15px,1.35vw,21px)' }}>
              {stats.absent}
            </b>
            人
          </span>
          {stats.outMissing > 0 ? (
            <span className="inline-flex items-baseline gap-1.5 text-amber-300/85">
              <span className="size-1.5 self-center rounded-full bg-amber-400" aria-hidden />
              未签退
              <b className="font-semibold tabular-nums" style={{ fontSize: 'clamp(15px,1.35vw,21px)' }}>
                {stats.outMissing}
              </b>
              人
            </span>
          ) : null}
        </div>

        {/* 扩展位：后端 `/live` 补上 `absentNames` 后 chips 自动出现；没有就只留上面的人数 */}
        {stats.absentNames.length > 0 ? (
          <div
            className="mt-1.5 flex max-h-[12vh] flex-wrap gap-1.5 overflow-y-auto overscroll-contain pr-1"
            style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.18) transparent' }}
          >
            {stats.absentNames.map((name, index) => (
              <span
                key={`${name}-${index}`}
                className="rounded-full border border-white/10 bg-white/[0.06] px-2 py-[2px] text-[clamp(10px,0.8vw,12px)] text-white/55"
              >
                {name}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      {stats.revoked > 0 ? (
        <p className="-mt-[1.2vh] text-[clamp(11px,0.85vw,13px)] text-white/35">
          另有 {stats.revoked} 条打卡已作废（不计入到场，人员回到「未到」）
        </p>
      ) : null}
    </div>
  );
}
