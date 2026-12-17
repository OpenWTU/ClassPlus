/**
 * 签到域纯函数单测（无框架、无 DB）：相位边界、Haversine、围栏、四态流转矩阵。
 *
 * 为什么不用 jest：仓库没有测试依赖（apps/api 的 devDependencies 只有 typescript/@types）。
 * 这里用 node:assert 直接跑，`tsc` 视它为一个普通模块（import 无副作用，只有 `require.main` 时才执行）。
 *
 * 运行方式（任选其一）：
 *   npx tsc src/modules/checkin/checkin.pure-test.ts --outDir /tmp/checkin-test \
 *     --module commonjs --target es2022 --skipLibCheck && node /tmp/checkin-test/checkin.pure-test.js
 *   # 或整包 build 后：node dist/modules/checkin/checkin.pure-test.js
 */

import assert from 'node:assert/strict';
import {
  checkinDeadline,
  phaseAllowsCheckin,
  phaseAllowsCheckout,
  phaseTimingOf,
  phaseWindows,
  resolvePhase,
  statusForPhase,
  type CheckinPhase,
  type PhaseTiming,
} from './checkin.phase';
import {
  earliestOpenFrom,
  evaluateTodo,
  sortTodoItems,
  type TodoAction,
  type TodoPolicy,
} from './checkin.todo';
import { distanceMeters, evaluateFence, hasPosition, roundMeters } from './checkin.geo';
import {
  canReview,
  reviewStatusForRisks,
  reviewTransition,
  type ReviewDecision,
  type ReviewStatus,
} from './checkin.review';
import { mergeLeave, summarize } from '../activity/roster.service';
import {
  LIVE_CHALLENGE_TTL_MS,
  LIVE_WINDOW_SECONDS,
  isLiveChallenge,
  pickReusableLiveChallenge,
} from './checkin.live';

interface Case {
  name: string;
  run: () => void;
}

const cases: Case[] = [];
const test = (name: string, run: () => void) => cases.push({ name, run });

// ---------------------------------------------------------------------------
// 1. 相位边界（契约 §1）
// ---------------------------------------------------------------------------

const START = new Date('2026-12-01T10:00:00+08:00');
const END = new Date('2026-12-01T12:00:00+08:00');
const W = 15; // 分钟

const timing = (allowCheckout = true, windowMin = W, over: Partial<PhaseTiming> = {}): PhaseTiming => ({
  ...phaseTimingOf(START, END, { windowMin, allowCheckout }),
  ...over,
});

const at = (hhmmss: string): Date => new Date(`2026-12-01T${hhmmss}+08:00`);

test('phase: W=15 的五个边界（左闭右闭）', () => {
  const t = timing(true);
  assert.equal(resolvePhase(t, at('09:44:59')), 'before', '09:44:59 应为 before');
  assert.equal(resolvePhase(t, at('09:45:00')), 'checkin', 'startAt−W 整点应为 checkin');
  assert.equal(resolvePhase(t, at('10:00:00')), 'checkin', 'startAt 整点应为 checkin');
  assert.equal(resolvePhase(t, at('10:15:00')), 'checkin', 'startAt+W 整点仍为 checkin');
  assert.equal(resolvePhase(t, at('10:15:01')), 'late', 'startAt+W 之后 1 秒为 late');
  // 2026-12-06 起 late 上界是 endAt − W（lateUntil），签退窗口一开就不再收人
  assert.equal(resolvePhase(t, at('11:45:00')), 'late', 'endAt−W 整点仍为 late（lateUntil 左闭）');
  assert.equal(resolvePhase(t, at('11:45:01')), 'checkout', 'endAt−W 之后 1 秒为 checkout');
  assert.equal(resolvePhase(t, at('12:00:00')), 'checkout', 'endAt 整点为 checkout');
  assert.equal(resolvePhase(t, at('12:15:00')), 'checkout', 'endAt+W 整点仍为 checkout');
  assert.equal(resolvePhase(t, at('12:15:01')), 'ended', 'endAt+W 之后 1 秒为 ended');
});

test('phase: allowCheckout=false 时补签窗口开到 endAt+W（与签退窗口同一条边界）', () => {
  const t = timing(false);
  assert.equal(resolvePhase(t, at('11:45:00')), 'late', 'lateUntil 整点仍可签');
  assert.equal(
    resolvePhase(t, at('11:45:01')),
    'late',
    '过了 lateUntil 但不开签退 → 仍是 late（补签），不再立刻 ended',
  );
  assert.equal(resolvePhase(t, at('12:00:00')), 'late', 'endAt 整点仍可补签');
  assert.equal(resolvePhase(t, at('12:15:00')), 'late', 'endAt+W 整点仍可补签');
  assert.equal(resolvePhase(t, at('12:15:01')), 'ended', 'endAt+W 之后才 ended');
});

test('phase: 签到窗口上界收敛到 endAt（活动短于 2W 的退化情形）', () => {
  // 10:00-10:05，W=15 → 若只看 startAt+W 会允许 10:05 之后签到，这里必须已于 endAt 截止
  const short = phaseTimingOf(START, at('10:05:00'), { windowMin: W, allowCheckout: true });
  assert.equal(resolvePhase(short, at('10:04:59')), 'checkin');
  assert.equal(resolvePhase(short, at('10:05:00')), 'checkin', 'endAt 当刻仍可签到');
  assert.equal(resolvePhase(short, at('10:05:01')), 'checkout', '过了 endAt 只能签退');
  assert.equal(resolvePhase(short, at('10:20:00')), 'checkout');
  assert.equal(resolvePhase(short, at('10:20:01')), 'ended');
  const noCheckout = phaseTimingOf(START, at('10:05:00'), { windowMin: W, allowCheckout: false });
  // 不开签退：补签窗口到 endAt+W = 10:20，而不是 endAt 就停
  assert.equal(resolvePhase(noCheckout, at('10:05:01')), 'late', '过 endAt 仍可补签');
  assert.equal(resolvePhase(noCheckout, at('10:20:00')), 'late', 'endAt+W 整点仍可补签');
  assert.equal(resolvePhase(noCheckout, at('10:20:01')), 'ended');
});

test('phase: windowMin=0 时 startAt 当刻之后立刻 late', () => {
  const zero = timing(true, 0);
  assert.equal(resolvePhase(zero, new Date(START.getTime() - 1)), 'before');
  assert.equal(resolvePhase(zero, START), 'checkin');
  assert.equal(resolvePhase(zero, new Date(START.getTime() + 1)), 'late');
});

test('phase: 窗口坐标与 phaseWindows 一致', () => {
  const w = phaseWindows(timing(true));
  assert.equal(w.openFrom.toISOString(), new Date(START.getTime() - W * 60_000).toISOString());
  assert.equal(w.lateFrom.toISOString(), new Date(START.getTime() + W * 60_000).toISOString());
  assert.equal(w.checkinEnd.toISOString(), w.lateFrom.toISOString());
  assert.equal(w.lateUntil.toISOString(), new Date(END.getTime() - W * 60_000).toISOString());
  assert.equal(w.checkoutEnd.toISOString(), new Date(END.getTime() + W * 60_000).toISOString());
});

test('phase: checkinDeadline 与 phaseAllowsCheckin 同源（含短活动）', () => {
  assert.equal(checkinDeadline(timing(true)).toISOString(), at('11:45:00').toISOString(), '常规活动到 lateUntil');
  assert.equal(checkinDeadline(timing(false)).toISOString(), at('12:15:00').toISOString(), '不开签退到 checkoutEnd');

  // 短活动 10:00–10:20，W=15：lateUntil(10:05) 早于 checkinEnd(10:15)，签到实际开到 10:15
  const short = phaseTimingOf(START, at('10:20:00'), { windowMin: W, allowCheckout: true });
  assert.equal(checkinDeadline(short).toISOString(), at('10:15:00').toISOString());
  for (const t of [timing(true), timing(false), short]) {
    const last = checkinDeadline(t);
    assert.equal(phaseAllowsCheckin(resolvePhase(t, last)), true, 'deadline 当刻仍可签到');
    assert.equal(
      phaseAllowsCheckin(resolvePhase(t, new Date(last.getTime() + 1))),
      false,
      'deadline 之后 1ms 不再允许签到',
    );
  }
});

test('phase: 能力矩阵（谁能在哪个相位做什么）', () => {
  assert.deepEqual(
    (['before', 'checkin', 'late', 'checkout', 'ended'] as const).map((phase) => [
      phase,
      phaseAllowsCheckin(phase),
      phaseAllowsCheckout(phase),
      statusForPhase(phase),
    ]),
    [
      ['before', false, false, null],
      // 2026-12-06 起 checkin/late 不再允许签退，只有 checkout 段可以
      ['checkin', true, false, 'present'],
      ['late', true, false, 'late'],
      ['checkout', false, true, null],
      ['ended', false, false, null],
    ],
  );
});

// ---------------------------------------------------------------------------
// 2. Haversine（契约 §2）
// ---------------------------------------------------------------------------

test('geo: 赤道 1° 纬度 = πR/180 ≈ 111194.93 m', () => {
  const d = distanceMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
  assert.ok(Math.abs(d - (Math.PI * 6_371_000) / 180) < 0.01, `实测 ${d}`);
  assert.ok(Math.abs(d - 111_194.93) < 0.05, `实测 ${d}`);
});

test('geo: 同一坐标距离为 0、对称、反对跖点 = πR', () => {
  assert.equal(distanceMeters({ lat: 39.9, lng: 116.4 }, { lat: 39.9, lng: 116.4 }), 0);
  const a = distanceMeters({ lat: 39.9087, lng: 116.3975 }, { lat: 39.9163, lng: 116.3972 });
  const b = distanceMeters({ lat: 39.9163, lng: 116.3972 }, { lat: 39.9087, lng: 116.3975 });
  assert.ok(Math.abs(a - b) < 1e-6, '对称性');
  const antipodal = distanceMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 180 });
  assert.ok(Math.abs(antipodal - Math.PI * 6_371_000) < 1, `实测 ${antipodal}`);
});

test('geo: 天安门→太和殿 ≈ 848 m（0.001° 纬度 ≈ 111.19 m）', () => {
  const d = distanceMeters({ lat: 39.908722, lng: 116.397499 }, { lat: 39.916345, lng: 116.397155 });
  assert.ok(d > 840 && d < 860, `实测 ${d}`);
  const mm = distanceMeters({ lat: 0, lng: 0 }, { lat: 0.001, lng: 0 });
  assert.ok(Math.abs(mm - 111.1949) < 0.01, `实测 ${mm}`);
  assert.equal(roundMeters(111.6), 112);
});

test('geo: 围栏按 dist > radius + 精度容差 判定、缺坐标不拒（由业务层判 location_required）', () => {
  const fence = { lat: 39.9087, lng: 116.3975, radius: 200 };
  const inside = evaluateFence(fence, { lat: 39.9097, lng: 116.3975 }, 20); // 约 111 m
  assert.equal(inside.hasPosition, true);
  assert.equal(inside.outside, false);
  assert.equal(inside.radius, 200);
  const outside = evaluateFence(fence, { lat: 39.9187, lng: 116.3975 }, 20); // 约 1112 m
  assert.equal(outside.outside, true);
  assert.ok((outside.distM ?? 0) > 1000);
  const missing = evaluateFence(fence, {}, 20);
  assert.equal(missing.hasPosition, false);
  assert.equal(missing.outside, false);
  assert.equal(hasPosition({ lat: 121, lng: 0 }), false, '纬度越界不算有效坐标');
  assert.equal(hasPosition({ lat: Number.NaN, lng: 0 }), false);
  const noisy = evaluateFence(fence, { lat: 39.9087, lng: 116.3975 }, 150);
  assert.equal(noisy.lowAccuracy, true, '精度 >100m 应记 low_gps_accuracy');
  assert.equal(noisy.tolerance, 100, '容差上限 100m，不随 accuracy 无限放大');
});

test('geo: 精度圆与围栏相交就不判圈外（室内漂移不再误杀）', () => {
  const fence = { lat: 39.9087, lng: 116.3975, radius: 200 };
  // 0.002° ≈ 222 m：超出 200 米围栏，但精度 120 米（容差封顶 100）→ 222 ≤ 300，判在圈内
  const edge = evaluateFence(fence, { lat: 39.9107, lng: 116.3975 }, 120);
  assert.equal(edge.outside, false, '上报点超出但精度圆仍与围栏相交');
  assert.equal(edge.tolerance, 100);
  // 0.005° ≈ 556 m：远离围栏，容差救不了
  const far = evaluateFence(fence, { lat: 39.9137, lng: 116.3975 }, 120);
  assert.equal(far.outside, true, '远离围栏仍要拒');
  // 不传精度：行为与改造前一致
  const legacy = evaluateFence(fence, { lat: 39.9107, lng: 116.3975 });
  assert.equal(legacy.tolerance, 0);
  assert.equal(legacy.outside, true, '老客户端不传 accuracy 时按严格半径判');
});

// ---------------------------------------------------------------------------
// 3. 审批四态流转矩阵（契约 §3）
// ---------------------------------------------------------------------------

const STATUSES: ReviewStatus[] = ['pending', 'approved', 'rejected', 'revoked'];
const DECISIONS: ReviewDecision[] = ['approve', 'reject', 'revoke', 'restore'];

const EXPECTED: Record<ReviewDecision, Record<ReviewStatus, ReviewStatus | null>> = {
  approve: { pending: 'approved', approved: null, rejected: 'approved', revoked: null },
  reject: { pending: 'rejected', approved: null, rejected: null, revoked: null },
  revoke: { pending: 'revoked', approved: 'revoked', rejected: null, revoked: null },
  restore: { pending: null, approved: null, rejected: 'approved', revoked: 'approved' },
};

test('review: 4×4 = 16 组合全部按契约表判定', () => {
  const rows: string[] = [];
  for (const decision of DECISIONS) {
    for (const current of STATUSES) {
      const expected = EXPECTED[decision][current];
      const transition = reviewTransition(current, decision);
      assert.equal(transition.ok, expected !== null, `${decision} on ${current} 合法性不符`);
      assert.equal(transition.next, expected, `${decision} on ${current} 目标态不符`);
      rows.push(`${current} --${decision}--> ${transition.next ?? '（400）'}`);
    }
  }
  assert.equal(rows.length, 16);
});

test('review: 不允许的组合返回可用 decision 列表（进 400 details）', () => {
  const revokeApproved = reviewTransition('approved', 'revoke');
  assert.equal(revokeApproved.ok, true);
  assert.equal(revokeApproved.next, 'revoked');
  const rejectApproved = reviewTransition('approved', 'reject');
  assert.equal(rejectApproved.ok, false);
  assert.deepEqual([...rejectApproved.allowed], ['revoke'], 'approved 只能 revoke');
  const approveApproved = reviewTransition('approved', 'approve');
  assert.equal(approveApproved.ok, false, '同态重复审批必须 400');
  assert.equal(canReview('revoked', 'restore'), true);
  assert.equal(canReview('revoked', 'approve'), false, 'revoked 只能 restore，不能直接 approve');
  assert.equal(canReview('rejected', 'reject'), false);
  assert.equal(canReview('pending', 'restore'), false);
});

test('review: 风险升级 pending（impossible_speed 或 标记数 ≥2）', () => {
  assert.equal(reviewStatusForRisks([]), 'approved');
  assert.equal(reviewStatusForRisks(['shared_device']), 'approved');
  assert.equal(reviewStatusForRisks(['shared_device', 'low_gps_accuracy']), 'pending');
  assert.equal(reviewStatusForRisks(['impossible_speed']), 'pending');
  assert.equal(reviewStatusForRisks(['low_gps_accuracy']), 'approved', '单项精度差不升级待审');
  assert.equal(reviewStatusForRisks(['shared_device', 'shared_device']), 'approved', '重复标记去重后只算 1 个');
});

// ---------------------------------------------------------------------------
// 4. 极简模式：现在我该签什么（GET /checkin/todo 的纯逻辑）
// ---------------------------------------------------------------------------

const todoPolicy = (over: Record<string, unknown> = {}): TodoPolicy =>
  ({
    methods: ['qr'],
    allowCheckout: true,
    passcode: undefined,
    fence: undefined,
    ...over,
  }) as unknown as TodoPolicy;

const FENCE = { lat: 39.9087, lng: 116.3975, radius: 200 };
const IN_RECORD = { status: 'present', reviewStatus: 'approved' };

const decide = (
  phase: CheckinPhase,
  over: Record<string, unknown> = {},
  myCheckin: { status: string; reviewStatus: string } | null = null,
  myCheckout: { status: string; reviewStatus: string } | null = null,
) => evaluateTodo({ phase, policy: todoPolicy(over), myCheckin, myCheckout });

test('todo: 未签到时相位决定动作（没签到就不可能签退）', () => {
  assert.deepEqual(
    (['before', 'checkin', 'late', 'checkout', 'ended'] as const).map((phase) => decide(phase).action),
    ['none', 'checkin', 'checkin', 'none', 'none'],
  );
  assert.equal(decide('before').reason, '还没到签到时间');
  assert.equal(decide('checkout').reason, '签到已截止', '签到截止后没签过 = 只能找班委');
  assert.equal(decide('ended').reason, '活动已结束');
  assert.equal(decide('checkin').reason, null, '能做就别给 reason');
});

test('todo: 已签到 → 该签退；未开签退/已签退/记录作废都不给按钮', () => {
  // 2026-12-06：签退只认 checkout 段。checkin/late 段签到即可，不给签退按钮
  // （否则活动 11:30 结束、9:41 点一下也能签退，班委和学生都会误点）
  assert.equal(decide('checkin', {}, IN_RECORD).action, 'none', '签到中不许提前签退');
  assert.equal(decide('late', {}, IN_RECORD).action, 'none', '迟到段同样不许签退');
  assert.equal(decide('checkout', {}, IN_RECORD).action, 'checkout', '签退窗口内才给按钮');
  assert.equal(
    decide('checkout', {}, IN_RECORD).requires,
    'qr',
    '签退与签到走同一套凭证校验（selfCheckin 对 out 也调 resolveCredential）',
  );

  const noCheckout = decide('checkout', { allowCheckout: false }, IN_RECORD);
  assert.equal(noCheckout.action, 'none');
  assert.equal(noCheckout.reason, '已签到');

  const done = decide('checkout', {}, IN_RECORD, { status: 'present', reviewStatus: 'approved' });
  assert.equal(done.action, 'none');
  assert.equal(done.reason, '已签到并签退');

  assert.equal(
    decide('checkout', {}, { status: 'present', reviewStatus: 'pending' }).action,
    'checkout',
    '待审的签到也算「已签到」，签退跟着待审（旧站不变量）',
  );
  const revoked = decide('checkout', {}, { status: 'present', reviewStatus: 'revoked' });
  assert.equal(revoked.action, 'none');
  assert.equal(revoked.reason, '签到记录未生效');
  // late 段不给签退按钮，但待审记录要说明「在等审批」而不是干瘪的「已签到」
  assert.equal(
    decide('late', {}, { status: 'late', reviewStatus: 'pending' }).reason,
    '签到待班委审核',
    '迟到段 + 待审：要解释在等审批',
  );
  // 签退窗口内、签到待审 → 仍然给签退按钮，且不需要额外说明
  assert.equal(
    decide('checkout', {}, { status: 'present', reviewStatus: 'pending' }).reason,
    null,
    '能签退就别给 reason',
  );
});

test('todo: 凭证优先级（qr/location 双开 = 两样都要）与 autoRunnable', () => {
  const auto = decide('checkin', { methods: ['location'], fence: FENCE });
  assert.equal(auto.autoRunnable, true);
  assert.equal(auto.requires, 'location', '有围栏的定位可以全自动');

  const noFence = decide('checkin', { methods: ['location'] });
  assert.equal(noFence.autoRunnable, false, '没围栏不算自动');
  assert.equal(noFence.requires, 'location');

  /**
   * qr 和 location 都开 → 服务端要求**两样都满足**（resolveCredential 逐项校验）。
   * 只报一个会让前端给错动作：学生点「允许定位」→ 400 `credential_required`，
   * 而那个错误卡上原本只有「重试」，等于死路。
   */
  assert.equal(
    decide('checkin', { methods: ['qr', 'location'], fence: FENCE }).requires,
    'qr+location',
    '双开必须是「两样都要」，不能被 autoRunnable 抢成 location',
  );
  assert.equal(
    decide('checkin', { methods: ['qr', 'location'] }).requires,
    'qr+location',
    '没围栏也是两样都要',
  );
  assert.equal(decide('checkin', { methods: ['manual'] }).requires, 'manual');
  assert.equal(decide('checkin', { methods: ['location'], fence: FENCE }).autoRunnable, true);
  assert.equal(decide('before').requires, null, '没得签就不需要凭证');
});

test('todo: 排序 checkout > checkin > late > before > ended，同档按开始时间', () => {
  const at = (h: number) => `2026-12-01T${String(h).padStart(2, '0')}:00:00.000Z`;
  const rows = sortTodoItems([
    { activityId: '5', phase: 'ended' as CheckinPhase, action: 'none' as TodoAction, startAt: at(1) },
    { activityId: '4', phase: 'before' as CheckinPhase, action: 'none' as TodoAction, startAt: at(2) },
    { activityId: '3', phase: 'late' as CheckinPhase, action: 'checkin' as TodoAction, startAt: at(3) },
    { activityId: '2', phase: 'checkin' as CheckinPhase, action: 'checkin' as TodoAction, startAt: at(4) },
    { activityId: '1', phase: 'checkin' as CheckinPhase, action: 'checkout' as TodoAction, startAt: at(5) },
    { activityId: '6', phase: 'checkin' as CheckinPhase, action: 'checkin' as TodoAction, startAt: at(3) },
  ]);
  assert.deepEqual(
    rows.map((row) => row.activityId),
    ['1', '6', '2', '3', '4', '5'],
    '签退最急；同档按开始时间升序（6 早于 2）',
  );
});

test('todo: nextAt 取所有 before 活动里最早的开放时刻', () => {
  const open = (iso: string) => new Date(iso);
  assert.equal(earliestOpenFrom([]), null);
  assert.equal(
    earliestOpenFrom([{ phase: 'checkin', openFrom: open('2026-12-01T09:00:00Z') }]),
    null,
    '已经开始的不算「即将开放」',
  );
  const next = earliestOpenFrom([
    { phase: 'before', openFrom: open('2026-12-01T12:00:00Z') },
    { phase: 'before', openFrom: open('2026-12-01T10:30:00Z') },
    { phase: 'ended', openFrom: open('2026-12-01T08:00:00Z') },
  ]);
  assert.equal(next?.toISOString(), '2026-12-01T10:30:00.000Z');
});

// ---------------------------------------------------------------------------
// 5. 统计口径：请假与待审不能重复占位
// ---------------------------------------------------------------------------

test('stats: 待审 + 已批假只计 pending，不再同时计 leave', () => {
  const records = [{ personSno: 'A', status: 'present', reviewStatus: 'pending' }];
  const counted = summarize(records);
  assert.deepEqual(counted, { present: 0, late: 0, leave: 0, pending: 1 });
  const merged = mergeLeave(counted, records, ['A', 'B']);
  assert.equal(merged.pending, 1);
  assert.equal(merged.leave, 1, 'A 已在 pending 里占位，只有 B 算请假');
  assert.equal(merged.present, 0);
});

test('stats: 已到场的人不再算请假；revoked/rejected 仍可按请假', () => {
  const records = [
    { personSno: 'A', status: 'present', reviewStatus: 'approved' },
    { personSno: 'B', status: 'present', reviewStatus: 'revoked' },
    { personSno: 'C', status: 'present', reviewStatus: 'rejected' },
  ];
  const counted = summarize(records);
  assert.deepEqual(counted, { present: 1, late: 0, leave: 0, pending: 0 });
  const merged = mergeLeave(counted, records, ['A', 'B', 'C', 'D']);
  assert.equal(merged.leave, 3, 'A 已到场不算假；B/C/D 计入请假');
});

// ---------------------------------------------------------------------------
// 6. 大屏码识别：必须按「签发 TTL」而不是剩余有效期判定
// ---------------------------------------------------------------------------

test('live: 静态码签发后 35 秒不得被当成大屏码（expiresAt 恰好落在 now+30s 内）', () => {
  assert.equal(LIVE_WINDOW_SECONDS, 30);
  const t0 = new Date('2026-12-01T11:00:00.000Z');
  // issueQrCode() 最短 TTL 60 秒
  const staticCode = { id: 1n, createdAt: t0, expiresAt: new Date(t0.getTime() + 60_000) };
  const nowMs = t0.getTime() + 35_000;
  // 只按旧条件（未过期、expiresAt <= now+30s、createdAt 在近 60s 内）会误判为 true
  assert.ok(staticCode.expiresAt.getTime() > nowMs);
  assert.ok(staticCode.expiresAt.getTime() <= nowMs + LIVE_CHALLENGE_TTL_MS);
  assert.equal(isLiveChallenge(staticCode, nowMs), false, '静态码 TTL=60s 不是大屏码');
  assert.equal(pickReusableLiveChallenge([staticCode], nowMs), null);
});

test('live: 真实大屏码剩余 29 秒可复用，剩余 4 秒触发轮换', () => {
  const t0 = new Date('2026-12-01T11:00:00.000Z');
  const live = { id: 2n, createdAt: t0, expiresAt: new Date(t0.getTime() + 30_000) };
  assert.equal(pickReusableLiveChallenge([live], t0.getTime() + 1_000)?.id, 2n, '剩余 29s 应命中');
  assert.equal(pickReusableLiveChallenge([live], t0.getTime() + 26_000), null, '剩余 4s 应换新');
  // DB now() 与应用时钟的毫秒级偏差让 TTL 略大于 30s 时仍能识别
  const skewed = { id: 3n, createdAt: t0, expiresAt: new Date(t0.getTime() + 31_000) };
  assert.equal(isLiveChallenge(skewed, t0.getTime() + 1_000), true);
});

test('live: 静态码与真实大屏码并存时只挑大屏码', () => {
  const t0 = new Date('2026-12-01T11:00:00.000Z');
  const staticCode = { id: 9n, createdAt: t0, expiresAt: new Date(t0.getTime() + 60_000) };
  const live = { id: 8n, createdAt: new Date(t0.getTime() + 20_000), expiresAt: new Date(t0.getTime() + 50_000) };
  const nowMs = t0.getTime() + 31_000;
  assert.equal(pickReusableLiveChallenge([staticCode, live], nowMs)?.id, 8n);
  // 假造的长码（时区错位迁移数据）即使很新也不认
  const migrated = { id: 10n, createdAt: t0, expiresAt: new Date(t0.getTime() + 8 * 3600_000) };
  assert.equal(isLiveChallenge(migrated, t0.getTime() + 1_000), false);
});

// ---------------------------------------------------------------------------

function main(): void {
  let failed = 0;
  const failures: string[] = [];
  for (const item of cases) {
    try {
      item.run();
      console.log(`  ok   ${item.name}`);
    } catch (error) {
      failed += 1;
      failures.push(`${item.name}: ${(error as Error).message}`);
      console.log(`  FAIL ${item.name}\n       ${(error as Error).message}`);
    }
  }
  console.log(`\n${cases.length - failed}/${cases.length} 通过`);
  if (failed > 0) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

export { cases, main };
