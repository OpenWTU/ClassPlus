import { ConflictException } from '@nestjs/common';
import type { SignupMode } from '@classplus/db';

/**
 * 名额模式语义 —— **全仓唯一一处**（对应 docs/spec/signup.md §2.2 的 decide_new_status）。
 *
 *   M1 满即拒          → 满了抛 409，不建记录
 *   M2 满转候补        → 有位置 confirmed；满了 allowWaitlist ? waitlist(seq) : 409
 *   M3 先 pending 不占位 → 提交阶段完全不看 capacity，竞争发生在审核那一刻
 *   M4 审核通过无条件    → 同上 pending，审核必 confirmed（可超额）
 *   M5 仅后台代报       → 代报直接 confirmed，不受名额限制（本人报名在 controller 层 403）
 *
 * 参数里不放 Prisma：confirmed 由调用方在**同一个事务、同一把行锁下**数出来，
 * nextWaitSeq 是惰性取号（只有真的进候补才查一次 MAX）。
 */

export type CapacityDecision = { status: 'confirmed' | 'waitlist' | 'pending'; waitSeq: number | null };

export type GroupCapacity = { mode: SignupMode; capacity: number; allowWaitlist: boolean };

const full = (message: string) => new ConflictException({ code: 'capacity_full', message });

/** 提交报名时的状态判定 */
export async function decideNewStatus(
  g: GroupCapacity,
  confirmed: number,
  nextWaitSeq: () => Promise<number>,
): Promise<CapacityDecision> {
  switch (g.mode) {
    case 'M1':
      if (confirmed >= g.capacity) throw full('名额已满');
      return { status: 'confirmed', waitSeq: null };
    case 'M2':
      if (confirmed < g.capacity) return { status: 'confirmed', waitSeq: null };
      if (g.allowWaitlist) return { status: 'waitlist', waitSeq: await nextWaitSeq() };
      throw full('名额已满，且该组别不设候补');
    case 'M3':
    case 'M4':
      return { status: 'pending', waitSeq: null };
    case 'M5':
      return { status: 'confirmed', waitSeq: null };
    default:
      throw new ConflictException({ code: 'bad_mode', message: '未知的名额模式' });
  }
}

/** 审核通过时的状态判定：只有 M3 在审核那一刻竞争名额，其它模式一律 confirmed */
export async function decideReviewStatus(
  g: GroupCapacity,
  confirmed: number,
  nextWaitSeq: () => Promise<number>,
): Promise<CapacityDecision> {
  if (g.mode !== 'M3') return { status: 'confirmed', waitSeq: null };
  if (confirmed < g.capacity) return { status: 'confirmed', waitSeq: null };
  if (g.allowWaitlist) return { status: 'waitlist', waitSeq: await nextWaitSeq() };
  throw full('名额已满，且该组别不设候补');
}
