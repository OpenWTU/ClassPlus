/**
 * 进程内近似滑动窗口限流（双窗口加权计数 + 防驱逐 DoS）。
 *
 * ## 重构说明
 *
 * 1. **真滑动窗口（Sliding Window Counter）**：
 *    原实现是固定窗口（`resetAt = now + windowMs`），攻击者可在窗口边界两侧连续打出
 *    `2 * max` 次请求。现采用「当前窗口 + 上一窗口按剩余比例加权」，O(1) 内存消除边界突发。
 * 2. **防随机键驱逐攻击**：
 *    原实现满 `MAX_KEYS` 时直接按插入顺序删掉前 20% 的键 —— 攻击者只需用 5000 个随机学号
 *    就能把正在爆破的目标账号从限流表里挤出去。现在优先清理已过期条目，仍超限时优先淘汰
 *    **低计数（非高风险）**条目，保护已触发或接近上限的限流桶不被驱逐。
 * 3. **单实例边界**：
 *    多实例部署时可保持 `RateLimiter` 方法签名不变，替换为 Redis Lua 实现。
 */
export interface RateLimitRule {
  /** 窗口长度（毫秒） */
  windowMs: number;
  /** 窗口内允许的次数 */
  max: number;
}

export interface RateLimitBucket {
  windowStart: number;
  currentCount: number;
  prevCount: number;
}

/**
 * 可插拔限流存储接口。
 * 默认使用单进程内存 Map，多实例部署时可实现此接口切换至 Redis。
 */
export interface RateLimitStore {
  readonly size: number;
  get(key: string): RateLimitBucket | undefined;
  set(key: string, bucket: RateLimitBucket): void;
  delete(key: string): boolean;
  entries(): IterableIterator<[string, RateLimitBucket]>;
}

export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly map = new Map<string, RateLimitBucket>();

  get size(): number {
    return this.map.size;
  }

  get(key: string): RateLimitBucket | undefined {
    return this.map.get(key);
  }

  set(key: string, bucket: RateLimitBucket): void {
    this.map.set(key, bucket);
  }

  delete(key: string): boolean {
    return this.map.delete(key);
  }

  entries(): IterableIterator<[string, RateLimitBucket]> {
    return this.map.entries();
  }
}

/** 同时跟踪的键数量上限。 */
const MAX_KEYS = 5000;

export class RateLimiter {
  private readonly buckets: RateLimitStore;

  constructor(store: RateLimitStore = new InMemoryRateLimitStore()) {
    this.buckets = store;
  }

  /** 计算给定时刻的滑动窗口有效计数 */
  private effectiveCount(bucket: RateLimitBucket, now: number, windowMs: number): number {
    const elapsed = now - bucket.windowStart;
    if (elapsed < 0) return bucket.currentCount;
    if (elapsed >= windowMs * 2) return 0;
    if (elapsed >= windowMs) {
      // 当前桶已滑入「上一窗口」，当前窗口计数为 0
      const weight = Math.max(0, 1 - (elapsed - windowMs) / windowMs);
      return bucket.currentCount * weight;
    }
    const prevWeight = Math.max(0, 1 - elapsed / windowMs);
    return bucket.currentCount + bucket.prevCount * prevWeight;
  }

  /**
   * 记一次并判断是否超限。
   *
   * @returns `true` 表示**已超限**，调用方应当拒绝
   */
  hit(key: string, rule: RateLimitRule): boolean {
    const now = Date.now();
    const windowMs = Math.max(1, rule.windowMs);
    const existing = this.buckets.get(key);

    if (!existing) {
      this.evictIfNeeded(now, windowMs);
      this.buckets.set(key, { windowStart: now, currentCount: 1, prevCount: 0 });
      return 1 > rule.max;
    }

    const elapsed = now - existing.windowStart;
    if (elapsed >= windowMs * 2) {
      existing.windowStart = now;
      existing.prevCount = 0;
      existing.currentCount = 1;
    } else if (elapsed >= windowMs) {
      existing.windowStart += windowMs;
      existing.prevCount = existing.currentCount;
      existing.currentCount = 1;
    } else {
      existing.currentCount += 1;
    }

    return this.effectiveCount(existing, now, windowMs) > rule.max;
  }

  /** 只查不算。用于"先判后做"的场景（比如在昂贵计算之前先挡一批） */
  exceeded(key: string, rule: RateLimitRule): boolean {
    const bucket = this.buckets.get(key);
    if (!bucket) return false;
    const now = Date.now();
    const windowMs = Math.max(1, rule.windowMs);
    const count = this.effectiveCount(bucket, now, windowMs);
    if (count <= 0) {
      this.buckets.delete(key);
      return false;
    }
    return count >= rule.max;
  }

  /** 成功后清零（登录成功应该把失败计数抹掉，否则正常用户会被历史失败拖累） */
  reset(key: string): void {
    this.buckets.delete(key);
  }

  /** 惰性清理：优先清已过期条目，仍满时淘汰低计数条目，防止随机键洪泛洗掉高风险桶 */
  private evictIfNeeded(now: number, defaultWindowMs: number): void {
    const expireSpan = defaultWindowMs * 2;
    if (this.buckets.size < MAX_KEYS) {
      if (this.buckets.size > MAX_KEYS / 2) {
        for (const [k, v] of this.buckets.entries()) {
          if (now - v.windowStart >= expireSpan) this.buckets.delete(k);
        }
      }
      return;
    }

    for (const [k, v] of this.buckets.entries()) {
      if (now - v.windowStart >= expireSpan) this.buckets.delete(k);
    }

    if (this.buckets.size >= MAX_KEYS) {
      const targetDrop = Math.ceil(MAX_KEYS * 0.2);
      const candidates = [...this.buckets.entries()].sort(
        (a, b) => a[1].currentCount + a[1].prevCount - (b[1].currentCount + b[1].prevCount),
      );
      for (let i = 0; i < Math.min(targetDrop, candidates.length); i++) {
        this.buckets.delete(candidates[i][0]);
      }
    }
  }
}

/**
 * 登录限流的两条规则。
 *
 * | 维度 | 窗口 | 上限 | 理由 |
 * |---|---|---|---|
 * | 账号 | 5 分钟 | 8 次 | 够正常手误，挡得住字典 |
 * | IP | 5 分钟 | 40 次 | 教室 WiFi 是 NAT，同 IP 会有几十人，必须放宽 |
 */
export const LOGIN_ACCOUNT_RULE: RateLimitRule = { windowMs: 5 * 60_000, max: 8 };
export const LOGIN_IP_RULE: RateLimitRule = { windowMs: 5 * 60_000, max: 40 };


/**
 * 多实例分布式滑动窗口限流器（基于 Redis Lua 原子计数）。
 * 当未启用 Redis 时自动回退到进程内 `RateLimiter`，保持调用侧零分支。
 */
export interface RedisEvalLike {
  eval(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown>;
}

const REDIS_SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local max_req = tonumber(ARGV[3])
local cur_slot = math.floor(now / window_ms)
local prev_slot = cur_slot - 1
local cur_key = key .. ":" .. tostring(cur_slot)
local prev_key = key .. ":" .. tostring(prev_slot)
local cur_cnt = tonumber(redis.call("GET", cur_key) or "0")
local prev_cnt = tonumber(redis.call("GET", prev_key) or "0")
local elapsed = now - (cur_slot * window_ms)
local weight = math.max(0, 1 - (elapsed / window_ms))
local effective = cur_cnt + (prev_cnt * weight)
if effective >= max_req then
  return 1
end
local next_cnt = redis.call("INCR", cur_key)
if next_cnt == 1 then
  redis.call("PEXPIRE", cur_key, window_ms * 2 + 1000)
end
return 0
`;

export class RedisSlidingWindowLimiter {
  private readonly fallback: RateLimiter;

  constructor(
    private readonly redisClient: RedisEvalLike | null,
    private readonly prefix = 'cp:rl',
    fallback = new RateLimiter(),
  ) {
    this.fallback = fallback;
  }

  async hit(key: string, rule: RateLimitRule): Promise<boolean> {
    if (!this.redisClient) {
      return this.fallback.hit(key, rule);
    }
    const windowMs = Math.max(1, rule.windowMs);
    const blocked = await this.redisClient.eval(
      REDIS_SLIDING_WINDOW_LUA,
      1,
      `${this.prefix}:${key}`,
      Date.now(),
      windowMs,
      rule.max,
    );
    return Number(blocked) === 1;
  }
}
