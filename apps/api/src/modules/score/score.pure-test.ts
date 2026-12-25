/**
 * 结算口径的纯单测：**请假不加分也不扣分**。
 *
 * 这条规则是班里最容易被质疑的一条（"我请假了为什么分掉了"），
 * 而它散落在 `collectTags`（leave 覆盖签到态）与 `buildPlan`（leave 直接跳过）两处，
 * 只靠读代码守不住 —— 任何一次"顺手优化"都可能把 leave 当 absent 处理。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPlan,
  isAttendanceScoredActivity,
  readPolicy,
  tagsFrom,
  type MetaView,
  type PolicyView,
  type Tag,
} from './settle.service';

const policy: PolicyView = {
  category: 'selfstudy',
  eventPoints: 3,
  countAbsent: true,
  countLate: true,
  countEarly: true,
  absentPenalty: 20,
  latePenalty: 1,
  missingOutPenalty: 1,
};

const meta: MetaView = {
  category: 'selfstudy',
  eventPoints: 3,
  scoreEnabled: true,
  countAbsent: true,
  countLate: true,
  countEarly: true,
};

const tag = (over: Partial<Tag> & Pick<Tag, 'sno' | 'status'>): Tag => ({
  name: over.sno,
  late: false,
  early: false,
  missingOut: false,
  ...over,
});

test('请假：不产生任何分录（不加分也不扣分）', () => {
  const items = buildPlan([tag({ sno: 'A', status: 'leave' })], policy, meta, '测试自习');
  assert.equal(items.length, 0, '请假必须 0 条分录；有分录就意味着加/扣分');
});

test('请假的人即使有签到记录（status 已被 collectTags 覆盖为 leave）也不加分', () => {
  const items = buildPlan(
    [tag({ sno: 'A', status: 'leave', late: true, missingOut: true })],
    policy,
    meta,
    '测试自习',
  );
  assert.equal(items.length, 0, 'late/missingOut 标志也不能让请假的人掉分');
});

test('对照：课程真正缺勤才会扣分（活动/自习不扣）', () => {
  const coursePolicy: PolicyView = {
    ...policy,
    category: 'course',
    eventPoints: 0,
    absentPenalty: 20,
    latePenalty: 10,
    missingOutPenalty: 10,
  };
  const courseMeta: MetaView = { ...meta, category: 'course', eventPoints: 0 };
  const items = buildPlan([tag({ sno: 'B', status: 'absent' })], coursePolicy, courseMeta, '测试课程');
  assert.equal(items.length, 1);
  assert.equal(items[0].category, 'absent');
  assert.equal(items[0].delta, -20);
});

test('对照：正常到场 +3', () => {
  const items = buildPlan([tag({ sno: 'C', status: 'present' })], policy, meta, '测试自习');
  assert.equal(items.length, 1);
  assert.equal(items[0].delta, 3);
});

test('考勤记录本身标成 leave：结算必须按请假算，不能变成 present', () => {
  /*
    真实事故（2026-12-13 下午自习）：班委把 7 个人记成「请假」，
    结算却给每人加了 3 分 —— 因为 tagsFrom 只单独处理 absent，
    late/early 之外的状态全落到 present。这条测试锁死这个分支。
  */
  const tags = tagsFrom({
    records: [
      { personSno: 'A', displayName: '甲', status: 'leave' },
      { personSno: 'B', displayName: '乙', status: 'present' },
    ],
    outAt: new Map(),
    leaves: [],
    members: [
      { sno: 'A', name: '甲' },
      { sno: 'B', name: '乙' },
    ],
    endAt: new Date('2026-12-13T17:30:00+08:00'),
    windowMin: 30,
    allowCheckout: false,
  });
  const a = tags.find((t: Tag) => t.sno === 'A');
  const b = tags.find((t: Tag) => t.sno === 'B');
  assert.equal(a?.status, 'leave', '标成请假的记录必须判成 leave');
  assert.equal(b?.status, 'present');
  // 请假 → 计划里 0 条，present → 1 条
  assert.equal(buildPlan(tags, policy, meta, '测试自习').filter((i) => i.sno === 'A').length, 0);
});

test('班委手工改判成的 early：没有签退记录也必须按早退计分', () => {
  const tags = tagsFrom({
    records: [{ personSno: 'A', displayName: '甲', status: 'early' }],
    outAt: new Map(),
    leaves: [],
    members: [{ sno: 'A', name: '甲' }],
    endAt: new Date('2026-12-13T17:30:00+08:00'),
    windowMin: 30,
    allowCheckout: false,
  });
  const a = tags.find((t: Tag) => t.sno === 'A');
  assert.equal(a?.status, 'early');
  assert.equal(a?.early, true);
  const items = buildPlan(
    tags,
    { ...policy, category: 'course', eventPoints: 0, absentPenalty: 20, latePenalty: 10, missingOutPenalty: 10 },
    { ...meta, category: 'course', eventPoints: 0, countLate: true, countEarly: true },
    '测试课程',
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].category, 'early');
  assert.equal(items[0].delta, -10);
});

test('早退开关关闭时，迟到的计分不能被一起吞掉', () => {
  const items = buildPlan(
    [tag({ sno: 'A', status: 'late', late: true, early: true })],
    { ...policy, category: 'course', absentPenalty: 20, latePenalty: 10, missingOutPenalty: 10 },
    { ...meta, category: 'course', eventPoints: 0, countLate: true, countEarly: false },
    '测试课程',
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].category, 'late');
  assert.equal(items[0].delta, -10);
});

test('迟到开关关闭时，缺签退仍按单项全额扣，不能按组合项减免', () => {
  const items = buildPlan(
    [tag({ sno: 'A', status: 'late', late: true, missingOut: true })],
    { ...policy, category: 'course', absentPenalty: 20, latePenalty: 10, missingOutPenalty: 10 },
    { ...meta, category: 'course', eventPoints: 0, countLate: false, countEarly: true },
    '测试课程',
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].category, 'missing_out');
  assert.equal(items[0].delta, -10);
});

test('迟到关闭、早退开启时，同时迟到早退按早退计分', () => {
  const items = buildPlan(
    [tag({ sno: 'A', status: 'late', late: true, early: true })],
    { ...policy, category: 'course', absentPenalty: 20, latePenalty: 10 },
    { ...meta, category: 'course', eventPoints: 0, countLate: false, countEarly: true },
    '测试课程',
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].category, 'early');
  assert.equal(items[0].delta, -10);
});


test('活动类（event）开启签到也参与考勤计分：按 eventPoints 加分、不签到不签退不扣分', () => {
  assert.equal(isAttendanceScoredActivity({ checkinEnabled: true }), true);
  assert.equal(isAttendanceScoredActivity({ checkinEnabled: false }), false);
  const eventPolicy: PolicyView = {
    category: 'event',
    eventPoints: 1,
    countAbsent: true,
    countLate: true,
    countEarly: true,
    absentPenalty: 20,
    latePenalty: 10,
    missingOutPenalty: 10,
  };
  const eventMeta: MetaView = {
    category: 'event',
    eventPoints: 1,
    scoreEnabled: true,
    countAbsent: true,
    countLate: true,
    countEarly: true,
  };
  const present = buildPlan([tag({ sno: 'A', status: 'present' })], eventPolicy, eventMeta, '27元旦');
  assert.equal(present.length, 1);
  assert.equal(present[0].category, 'present');
  assert.equal(present[0].delta, 1);
  const absent = buildPlan([tag({ sno: 'B', status: 'absent' })], eventPolicy, eventMeta, '27元旦');
  assert.equal(absent.length, 0, '活动缺席不扣分');
});


test('活动 / 自习：缺勤与缺签退不扣分（旧策略里的 20/10 也不生效）', () => {
  for (const category of ['event', 'selfstudy'] as const) {
    const legacyPolicy: PolicyView = {
      category,
      eventPoints: category === 'event' ? 1 : 3,
      countAbsent: true,
      countLate: true,
      countEarly: true,
      absentPenalty: 20,
      latePenalty: category === 'event' ? 10 : 1,
      missingOutPenalty: 10,
    };
    const legacyMeta: MetaView = {
      category,
      eventPoints: legacyPolicy.eventPoints,
      scoreEnabled: true,
      countAbsent: true,
      countLate: true,
      countEarly: true,
    };
    assert.deepEqual(
      buildPlan([tag({ sno: 'A', status: 'absent' })], legacyPolicy, legacyMeta, '测试'),
      [],
      `${category} 缺勤不应产生扣分分录`,
    );
    const present = buildPlan(
      [tag({ sno: 'B', status: 'present', missingOut: true })],
      legacyPolicy,
      legacyMeta,
      '测试',
    );
    assert.equal(present.length, 1);
    assert.equal(present[0].category, 'present');
    assert.equal(present[0].delta, legacyPolicy.eventPoints);
    const parsed = readPolicy({ category, absentPenalty: 20, missingOutPenalty: 10, eventPoints: legacyPolicy.eventPoints });
    assert.equal(parsed.absentPenalty, 0);
    assert.equal(parsed.missingOutPenalty, 0);
  }
});
