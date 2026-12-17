/**
 * 名额状态机的纯单测（不碰 Prisma / Nest 容器）。
 *
 * 为什么必须有：三条规则是**并发安全的前提**，但它们都只在事务里生效，
 * 一旦有人"顺手简化"就会静默退化 —— 比如把 M3 也按 capacity 拦掉，
 * 表面看是"防超卖"，实际是把审核制降级成了先到先得。
 *
 * 真实 QA（2026-12-12，线上 390px + 并发双请求）已经验过行为，
 * 但线上验证不会在 CI 里重跑，所以把判定固化成断言。
 *
 *   M1 满 → 409
 *   M2 满 + 允许候补 → waitlist(seq)；不许候补 → 409
 *   M3/M4 提交一律 pending（**不看 capacity**）
 *   M5 代报直接 confirmed
 *   审核：只有 M3 在那一刻竞争名额，其余一律 confirmed
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { decideNewStatus, decideReviewStatus, type GroupCapacity } from './signup.policy';

const seq = () => async () => 7;

const g = (mode: GroupCapacity['mode'], capacity: number, allowWaitlist = true): GroupCapacity => ({
  mode,
  capacity,
  allowWaitlist,
});

/** 断言抛出 409 capacity_full */
async function expectFull(p: Promise<unknown>): Promise<void> {
  await assert.rejects(p, (err: unknown) => {
    const e = err as { getStatus?: () => number; code?: string };
    assert.equal(e.getStatus?.(), 409);
    return true;
  });
}

test('M1：有名额 confirmed，满了直接 409（不建记录）', async () => {
  assert.deepEqual(await decideNewStatus(g('M1', 3), 2, seq()), { status: 'confirmed', waitSeq: null });
  await expectFull(decideNewStatus(g('M1', 3), 3, seq()));
  // 已超额（比如 M4 之后改模式）也要拒
  await expectFull(decideNewStatus(g('M1', 3), 5, seq()));
});

test('M2：满了进候补并取号；不设候补则 409', async () => {
  assert.deepEqual(await decideNewStatus(g('M2', 2), 1, seq()), { status: 'confirmed', waitSeq: null });
  assert.deepEqual(await decideNewStatus(g('M2', 2, true), 2, seq()), {
    status: 'waitlist',
    waitSeq: 7,
  });
  await expectFull(decideNewStatus(g('M2', 2, false), 2, seq()));
});

test('M3/M4：提交阶段完全不看 capacity，一律 pending', async () => {
  // 满员、甚至超额，都仍然是 pending —— 竞争发生在审核那一刻
  for (const mode of ['M3', 'M4'] as const) {
    assert.deepEqual(await decideNewStatus(g(mode, 1), 0, seq()), { status: 'pending', waitSeq: null });
    assert.deepEqual(await decideNewStatus(g(mode, 1), 1, seq()), { status: 'pending', waitSeq: null });
    assert.deepEqual(await decideNewStatus(g(mode, 1), 9, seq()), { status: 'pending', waitSeq: null });
  }
});

test('M5：代报直接 confirmed，不受 capacity 限制', async () => {
  assert.deepEqual(await decideNewStatus(g('M5', 1), 5, seq()), { status: 'confirmed', waitSeq: null });
});

test('审核：只有 M3 在此刻竞争名额', async () => {
  // M3 有空位 → confirmed
  assert.deepEqual(await decideReviewStatus(g('M3', 3), 2, seq()), { status: 'confirmed', waitSeq: null });
  // M3 满了 + 允许候补 → waitlist
  assert.deepEqual(await decideReviewStatus(g('M3', 3, true), 3, seq()), {
    status: 'waitlist',
    waitSeq: 7,
  });
  // M3 满了 + 不设候补 → 409
  await expectFull(decideReviewStatus(g('M3', 3, false), 3, seq()));

  // M4 明确允许超额；M1/M2/M5 走到审核说明是代报路径，也不拦
  assert.deepEqual(await decideReviewStatus(g('M4', 1), 99, seq()), { status: 'confirmed', waitSeq: null });
  assert.deepEqual(await decideReviewStatus(g('M2', 1), 1, seq()), { status: 'confirmed', waitSeq: null });
});
