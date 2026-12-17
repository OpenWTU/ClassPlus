/**
 * 进程内滑动窗口限流。
 *
 * ## 为什么需要它（2026-12-09 安全审查 H3）
 *
 * `/auth/login` 的本地口令路径**完全没有限流** —— `casdoorBudget()`
 * 只保护"回源 Casdoor"那一条分支。于是：
 *
 *   · 可以直接对 `POST /api/auth/login` 打口令字典，无任何惩罚
 *   · 附带 DoS：scrypt(N=16384) 每次约 16MB 内存、单核 50–100ms，
 *     100 并发登录就能吃满 1 核 + 1.6GB（部署是 1 核）
 *
 * 而且是**未认证可达**的。
 *
 * ## 为什么是进程内
 *
 * 当前是单实例部署。多实例时要换成 Redis —— 那时 `hit()` 的签名不变，
 * 只替换实现即可。这里不提前引入 Redis 依赖，避免为一个班级站的
 * 限流拉一个中间件。
 *
 * ## 设计取舍
 *
 * · 键 + 窗口 + 上限三元组，调用方决定粒度（按账号、按 IP，或两者都记）
 * · 只保留最近一次窗口内的计数，过期条目在下一次访问时惰性清理
 * · 上限满了**不重置**、不滑动延长 —— 到点自然过期，避免"越试越锁"
 * · 内存有硬上限（`MAX_KEYS`），防止有人拿随机学号把 Map 撑爆
 */
export interface RateLimitRule {
  /** 窗口长度（毫秒） */
  windowMs: number;
  /** 窗口内允许的次数 */
  max: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/** 同时跟踪的键数量上限。超了就清掉最早过期的一批 */
const MAX_KEYS = 5000;

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  /**
   * 记一次并判断是否超限。
   *
   * @returns `true` 表示**已超限**，调用方应当拒绝
   */
  hit(key: string, rule: RateLimitRule): boolean {
    const now = Date.now();
    const existing = this.buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      this.evictIfNeeded(now);
      this.buckets.set(key, { count: 1, resetAt: now + rule.windowMs });
      return false;
    }

    existing.count += 1;
    return existing.count > rule.max;
  }

  /** 只查不算。用于"先判后做"的场景（比如在昂贵计算之前先挡一批） */
  exceeded(key: string, rule: RateLimitRule): boolean {
    const b = this.buckets.get(key);
    if (!b || b.resetAt <= Date.now()) return false;
    return b.count >= rule.max;
  }

  /** 成功后清零（登录成功应该把失败计数抹掉，否则正常用户会被历史失败拖累） */
  reset(key: string): void {
    this.buckets.delete(key);
  }

  /** 惰性清理：只在插入新键时顺手清一批，避免定时器 */
  private evictIfNeeded(now: number): void {
    if (this.buckets.size < MAX_KEYS) {
      // 顺手清掉已过期的（小成本，摊到每次插入上）
      if (this.buckets.size > MAX_KEYS / 2) {
        for (const [k, v] of this.buckets) {
          if (v.resetAt <= now) this.buckets.delete(k);
        }
      }
      return;
    }
    // 到达上限：清掉所有已过期的；仍然超就丢掉最早的一批
    for (const [k, v] of this.buckets) {
      if (v.resetAt <= now) this.buckets.delete(k);
    }
    if (this.buckets.size >= MAX_KEYS) {
      let drop = Math.ceil(MAX_KEYS * 0.2);
      for (const k of this.buckets.keys()) {
        this.buckets.delete(k);
        if (--drop <= 0) break;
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
 *
 * IP 那条不能太严：一个班 31 人共用教室出口 IP，上课集中登录时
 * 10 分钟内可能有 30+ 次成功登录。所以只对**失败**计数，且上限放到 40。
 * 成功登录只清该账号的失败计数，不整桶清 IP：否则攻击者用一个自有账号
 * 成功登录一次，就能重置同一出口 IP 上对其他账号的爆破预算。
 */
export const LOGIN_ACCOUNT_RULE: RateLimitRule = { windowMs: 5 * 60_000, max: 8 };
export const LOGIN_IP_RULE: RateLimitRule = { windowMs: 5 * 60_000, max: 40 };
