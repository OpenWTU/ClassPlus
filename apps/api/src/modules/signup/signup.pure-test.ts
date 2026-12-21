/**
 * 名额状态机 + 报名活动创建/流转规则纯单测（不碰 Prisma / Nest 容器）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createActivitySchema, duplicateActivitySchema } from '@classplus/shared';
import { ACTIVITY_STATUS_FLOW } from '../activity/activity.policy';
import { updateActivitySchema } from '../activity/activity.dto';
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
  assert.deepEqual(await decideReviewStatus(g('M3', 3), 2, seq()), { status: 'confirmed', waitSeq: null });
  assert.deepEqual(await decideReviewStatus(g('M3', 3, true), 3, seq()), {
    status: 'waitlist',
    waitSeq: 7,
  });
  await expectFull(decideReviewStatus(g('M3', 3, false), 3, seq()));
  assert.deepEqual(await decideReviewStatus(g('M4', 1), 99, seq()), { status: 'confirmed', waitSeq: null });
  assert.deepEqual(await decideReviewStatus(g('M2', 1), 1, seq()), { status: 'confirmed', waitSeq: null });
});

test('活动创建 Schema 支持一步建组、立即发布与限报组数', () => {
  const parsed = createActivitySchema.parse({
    title: '春季志愿服务',
    classCode: 'CS2401',
    type: 'event',
    startAt: '2026-12-21T08:00:00.000Z',
    endAt: '2026-12-28T08:00:00.000Z',
    checkinEnabled: false,
    signupMaxGroups: 1,
    publishNow: true,
    groups: [
      { name: '上午组', capacity: 20, mode: 'M2', mutexKey: 'shift' },
      { name: '下午组', capacity: 20, mode: 'M2', mutexKey: 'shift' },
    ],
  });
  assert.equal(parsed.signupMaxGroups, 1);
  assert.equal(parsed.publishNow, true);
  assert.equal(parsed.groups?.length, 2);
  assert.equal(parsed.groups?.[0].allowWaitlist, true);
});

test('活动更新 Schema 允许修改 signupMaxGroups 且拦截越界值', () => {
  const ok = updateActivitySchema.parse({ signupMaxGroups: 0 });
  assert.equal(ok.signupMaxGroups, 0);
  assert.throws(() => updateActivitySchema.parse({ signupMaxGroups: -1 }));
  assert.throws(() => updateActivitySchema.parse({ signupMaxGroups: 51 }));
});

test('活动状态流转允许已结束重开（closed → open），复制选项默认解析', () => {
  assert.ok(ACTIVITY_STATUS_FLOW.closed.includes('open'));
  assert.ok(ACTIVITY_STATUS_FLOW.open.includes('paused'));
  assert.ok(ACTIVITY_STATUS_FLOW.open.includes('archived'));
  assert.deepEqual(duplicateActivitySchema.parse({ copyGroups: true }), { copyGroups: true });
  assert.deepEqual(duplicateActivitySchema.parse({}), {});
});
