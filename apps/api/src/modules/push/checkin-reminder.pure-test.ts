/**
 * 签到 / 签退到点提醒的边界纯单测。
 *
 * 这几条边界正是最容易写错的地方：提前一秒、开放那一刻、超过宽限、
 * 已推过、没开签退的活动。任何一条错了就是学生收不到提醒（或半夜被叫醒）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { dueReminders, type ReminderCandidate } from './checkin-reminder.service';

const base = (over: Partial<ReminderCandidate> = {}): ReminderCandidate => ({
  startAt: new Date('2026-12-16T08:00:00+08:00'),
  endAt: new Date('2026-12-16T09:30:00+08:00'),
  policy: { windowMin: 15, allowCheckout: true },
  checkinRemindedAt: null,
  checkoutRemindedAt: null,
  ...over,
});

const at = (s: string): number => new Date(s).getTime();

test('签到：窗口开放那一刻（startAt − windowMin）推', () => {
  assert.deepEqual(dueReminders(base(), at('2026-12-16T07:45:00+08:00')), ['checkin']);
});

test('签到：开放前 1 秒不推', () => {
  assert.deepEqual(dueReminders(base(), at('2026-12-16T07:44:59+08:00')), []);
});

test('签到：开放后超过 3 分钟宽限不再补推', () => {
  assert.deepEqual(dueReminders(base(), at('2026-12-16T07:48:01+08:00')), []);
});

test('签退：allowCheckout=true 在 endAt − windowMin 推', () => {
  assert.deepEqual(dueReminders(base(), at('2026-12-16T09:15:00+08:00')), ['checkout']);
});

test('签退：没开签退的活动不推签退', () => {
  const a = base({ policy: { windowMin: 15, allowCheckout: false } });
  assert.deepEqual(dueReminders(a, at('2026-12-16T09:15:00+08:00')), []);
});

test('已推过的标记不再重复推（重启不重发）', () => {
  const a = base({ checkinRemindedAt: new Date('2026-12-16T07:45:00+08:00') });
  assert.deepEqual(dueReminders(a, at('2026-12-16T07:45:30+08:00')), []);
});

test('windowMin 变了边界跟着变', () => {
  const a = base({ policy: { windowMin: 30, allowCheckout: false } });
  assert.deepEqual(dueReminders(a, at('2026-12-16T07:29:59+08:00')), []);
  assert.deepEqual(dueReminders(a, at('2026-12-16T07:30:00+08:00')), ['checkin']);
});

test('签退提醒只对开了签退的活动：宽限同样生效', () => {
  const a = base();
  assert.deepEqual(dueReminders(a, at('2026-12-16T09:18:01+08:00')), []);
  assert.deepEqual(dueReminders(a, at('2026-12-16T09:18:00+08:00')), ['checkout']);
});
