/**
 * 「实时动态」列表（签到 + 签退混合） —— 最多 8 条，新记录从上方滑入（CSS 动画，靠 key 触发，不用 JS 定时器）。
 *
 * key 用 `personSno + at`：同一个人下次再签（比如签退）会得到新 key 从而重新播动画；
 * 已有行在轮询刷新时 DOM 保持不变，不会反复闪。
 */

import { CheckCircle2, Clock3, Users } from 'lucide-react';
import type { LiveRecentItem } from './types';
import { formatClock } from './format';

export interface RecentFeedProps {
  items: LiveRecentItem[];
  /** 首次加载中 */
  loading: boolean;
}

const STATUS_META: Record<string, { label: string; color: string; bg: string }> = {
  present: { label: '已签到', color: '#34D399', bg: 'rgba(52,211,153,0.14)' },
  early: { label: '早退', color: '#38BDF8', bg: 'rgba(56,189,248,0.14)' },
  late: { label: '迟到', color: '#FBBF24', bg: 'rgba(251,191,36,0.14)' },
  leave: { label: '请假', color: '#94A3B8', bg: 'rgba(148,163,184,0.14)' },
  absent: { label: '未到', color: '#94A3B8', bg: 'rgba(148,163,184,0.14)' },
};

const METHOD_LABEL: Record<string, string> = {
  qr: '扫码',
  passcode: '口令',
  manual: '班委代签',
  location: '定位',
  import: '导入',
};

export function RecentFeed({ items, loading }: RecentFeedProps) {
  const rows = items.slice(0, 8);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-2 flex items-center justify-between">
        <p className="flex items-center gap-2 text-[clamp(13px,1.05vw,16px)] font-medium text-white/70">
          <Users className="size-4" aria-hidden />
          实时动态
        </p>
        <span className="text-[clamp(11px,0.85vw,13px)] tabular-nums text-white/35">
          {/* 这里的 rows 已经 slice(0,8)，写「共 N 条」会谎报总数 —— 大屏只有一屏位置 */}
          {items.length > 0 ? (items.length > rows.length ? `最近 ${rows.length} 条` : `${rows.length} 条`) : ''}
        </span>
      </div>

      {/* 8 条在 1080p 上正好铺满；更矮的投影屏（900/768）里自动出现细滚动条，
          不裁切、不顶掉二维码 —— 契约里也写的是「最近签到滚动」 */}
      <div
        className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain pr-1"
        style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.18) transparent' }}
      >
        {rows.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-[16px] border border-dashed border-white/10 py-6 text-center">
            <Clock3 className="size-5 text-white/25" aria-hidden />
            <p className="text-[clamp(12px,1vw,15px)] text-white/40">
              {loading ? '正在读取动态…' : '还没有人签到，等待第一位到场'}
            </p>
          </div>
        ) : (
          rows.map((item) => {
            const meta =
              item.direction === 'out'
                ? { label: '已签退', color: '#38BDF8', bg: 'rgba(56,189,248,0.14)' }
                : (STATUS_META[item.status] ?? STATUS_META.present);
            return (
              <div
                key={`${item.personSno}-${item.at}`}
                className="flex shrink-0 items-center gap-3 rounded-[14px] border border-white/[0.07] bg-white/[0.045] px-3 py-[clamp(5px,0.72vh,9px)]"
                style={{ animation: 'cp-live-row-in 460ms cubic-bezier(0.22, 1, 0.36, 1) both' }}
              >
                <CheckCircle2 className="size-[18px] shrink-0" style={{ color: meta.color }} aria-hidden />
                {/* 签到 / 签退 一眼分开：大屏是给教室里所有人看的，不能只靠状态词 */}
                <span
                  className="shrink-0 rounded-[6px] px-1.5 py-[2px] text-[clamp(9px,0.72vw,11px)] font-medium"
                  style={
                    item.direction === 'out'
                      ? { background: 'rgba(56,189,248,0.16)', color: '#7DD3FC' }
                      : { background: 'rgba(52,211,153,0.16)', color: '#6EE7B7' }
                  }
                >
                  {item.direction === 'out' ? '退' : '到'}
                </span>
                <span className="min-w-0 flex-1 truncate text-[clamp(13px,1.22vw,20px)] font-medium text-white">
                  {item.displayName}
                </span>
                <span
                  className="shrink-0 rounded-full px-2 py-[3px] text-[clamp(10px,0.8vw,12px)] font-medium"
                  style={{ background: meta.bg, color: meta.color }}
                >
                  {meta.label}
                </span>
                <span className="shrink-0 text-[clamp(10px,0.8vw,12px)] text-white/30">
                  {METHOD_LABEL[item.method] ?? item.method}
                </span>
                <span className="shrink-0 text-[clamp(12px,1.05vw,16px)] tabular-nums text-white/55">
                  {formatClock(item.at)}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
