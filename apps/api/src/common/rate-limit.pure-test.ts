/**
 * 滑动窗口限流器纯单测：验证正常放行、超限拦截、只查不算、重置以及自定义存储适配。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryRateLimitStore, RateLimiter, type RateLimitRule } from './rate-limit';

test('窗口内未超限放行，超过 max 后立即拦截', () => {
  const limiter = new RateLimiter();
  const rule: RateLimitRule = { windowMs: 60_000, max: 3 };

  assert.equal(limiter.hit('u1', rule), false);
  assert.equal(limiter.hit('u1', rule), false);
  assert.equal(limiter.hit('u1', rule), false);
  assert.equal(limiter.hit('u1', rule), true);
  assert.equal(limiter.exceeded('u1', rule), true);
});

test('exceeded 只查询不消耗配额，reset 后恢复可用', () => {
  const limiter = new RateLimiter();
  const rule: RateLimitRule = { windowMs: 60_000, max: 2 };

  assert.equal(limiter.exceeded('u2', rule), false);
  assert.equal(limiter.hit('u2', rule), false);
  assert.equal(limiter.exceeded('u2', rule), false);
  assert.equal(limiter.hit('u2', rule), false);
  assert.equal(limiter.exceeded('u2', rule), true);

  limiter.reset('u2');
  assert.equal(limiter.exceeded('u2', rule), false);
  assert.equal(limiter.hit('u2', rule), false);
});

test('支持注入外部 RateLimitStore（便于多实例切换 Redis）', () => {
  const store = new InMemoryRateLimitStore();
  const limiter = new RateLimiter(store);
  const rule: RateLimitRule = { windowMs: 60_000, max: 1 };

  assert.equal(limiter.hit('k1', rule), false);
  assert.equal(store.size, 1);
  assert.equal(limiter.hit('k1', rule), true);
});
