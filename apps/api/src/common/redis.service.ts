import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';

/**
 * 可选 Redis 基础设施服务。
 *
 * - 未配置 `REDIS_URL` 时保持静默禁用（`enabled === false`），单机私有化部署零额外开销。
 * - 配置 `REDIS_URL` 后提供键值缓存、Pub/Sub 跨节点事件广播以及原子分布式锁原语，
 *   支撑 API 多副本水平扩容（OIDC 流、下载票据、AuthContext 失效、WS 事件扇出与 Cron 锁）。
 */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly log = new Logger(RedisService.name);
  private readonly url: string;
  private client: Redis | null = null;
  private subClient: Redis | null = null;
  private readonly handlers = new Map<string, Set<(message: string) => void>>();

  constructor() {
    this.url = (process.env.REDIS_URL ?? '').trim();
    if (this.url) {
      this.client = new Redis(this.url, {
        maxRetriesPerRequest: 3,
        enableReadyCheck: true,
        lazyConnect: false,
      });
      this.client.on('error', (err) => {
        this.log.warn(`Redis 连接异常: ${err.message}`);
      });
    }
  }

  get enabled(): boolean {
    return this.client !== null;
  }

  get rawClient(): Redis | null {
    return this.client;
  }

  async get(key: string): Promise<string | null> {
    if (!this.client) return null;
    try {
      return await this.client.get(key);
    } catch (err) {
      this.log.warn(`Redis GET 失败 (${key}): ${(err as Error).message}`);
      return null;
    }
  }

  async setEx(key: string, ttlSeconds: number, value: string): Promise<boolean> {
    if (!this.client) return false;
    try {
      await this.client.set(key, value, 'EX', Math.max(1, Math.ceil(ttlSeconds)));
      return true;
    } catch (err) {
      this.log.warn(`Redis SETEX 失败 (${key}): ${(err as Error).message}`);
      return false;
    }
  }

  /**
   * 原子读取并删除（一次性消费）。
   * 下载票据必须「取走即销毁」，不能 GET 与 DEL 分两步（多节点并发可取两次）。
   */
  async takeOnce(key: string): Promise<string | null> {
    if (!this.client) return null;
    try {
      const lua = `local v = redis.call("GET", KEYS[1]) if v then redis.call("DEL", KEYS[1]) end return v`;
      const value = await this.client.eval(lua, 1, key);
      return typeof value === 'string' ? value : null;
    } catch (err) {
      this.log.warn(`Redis TAKEONCE 失败 (${key}): ${(err as Error).message}`);
      return null;
    }
  }

  async del(key: string): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.del(key);
    } catch (err) {
      this.log.warn(`Redis DEL 失败 (${key}): ${(err as Error).message}`);
    }
  }

  /** 原子获取分布式锁：SET key token NX PX ttlMs */
  async acquireLock(key: string, token: string, ttlMs: number): Promise<boolean> {
    if (!this.client) return false;
    try {
      const ok = await this.client.set(key, token, 'PX', Math.max(1000, ttlMs), 'NX');
      return ok === 'OK';
    } catch (err) {
      this.log.warn(`Redis 加锁失败 (${key}): ${(err as Error).message}`);
      return false;
    }
  }

  /** 原子释放分布式锁：仅当持锁 token 匹配时删除，防误删他人租约 */
  async releaseLock(key: string, token: string): Promise<void> {
    if (!this.client) return;
    const lua = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;
    try {
      await this.client.eval(lua, 1, key, token);
    } catch (err) {
      this.log.warn(`Redis 解锁失败 (${key}): ${(err as Error).message}`);
    }
  }

  async publish(channel: string, payload: string): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.publish(channel, payload);
    } catch (err) {
      this.log.warn(`Redis PUBLISH 失败 (${channel}): ${(err as Error).message}`);
    }
  }

  async subscribe(channel: string, handler: (message: string) => void): Promise<void> {
    if (!this.url) return;
    if (!this.subClient) {
      this.subClient = new Redis(this.url, {
        maxRetriesPerRequest: null,
        enableReadyCheck: true,
      });
      this.subClient.on('error', (err) => {
        this.log.warn(`Redis 订阅连接异常: ${err.message}`);
      });
      this.subClient.on('message', (ch, msg) => {
        const set = this.handlers.get(ch);
        if (!set) return;
        for (const fn of set) {
          try {
            fn(msg);
          } catch (err) {
            this.log.warn(`Redis 订阅回调异常 (${ch}): ${(err as Error).message}`);
          }
        }
      });
    }
    let set = this.handlers.get(channel);
    const isNewChannel = !set;
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
    }
    set.add(handler);
    if (isNewChannel) {
      try {
        await this.subClient.subscribe(channel);
      } catch (err) {
        this.log.warn(`Redis SUBSCRIBE 失败 (${channel}): ${(err as Error).message}`);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    const clients = [this.subClient, this.client].filter((c): c is Redis => c !== null);
    this.subClient = null;
    this.client = null;
    this.handlers.clear();
    await Promise.all(
      clients.map((c) =>
        c.quit().catch(() => {
          c.disconnect();
        }),
      ),
    );
  }
}
