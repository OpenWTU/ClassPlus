import { Injectable, Logger, NotFoundException, Optional, type OnModuleDestroy } from '@nestjs/common';
import { randomToken } from '../../common/crypto';
import { RedisService } from '../../common/redis.service';

/**
 * 一次性下载票据。
 *
 * ## 为什么需要它
 *
 * 移动端（尤其 Android WebView / iOS 主屏 PWA）里，
 * `URL.createObjectURL(blob) + <a download>` 这套是**静默失败**的：
 * 代码不报错、控制台没红字、文件就是不落盘。原因是 WebView 的下载
 * 必须由宿主 App 的 `DownloadListener` 接管，而 `blob:` URL 根本不会
 * 触发 `DownloadListener` —— 它没有真实网络请求。
 *
 * 所以凡是「后端动态生成、不在对象存储里」的文件（目前只有考勤 Excel），
 * 都必须先换成一个**真实的 http(s) 链接**给浏览器/WebView 去 GET，
 * 让平台按"普通下载"处理。
 *
 * ## 为什么放内存而不是数据库/对象存储
 *
 *   · 文件是几十 KB 的 xlsx，只在生成到点击之间存活 2 分钟
 *   · 单进程部署（`03-platform.md` §9.1 红线 3 已明确不上 cluster），内存 Map 够用
 *   · 落库要建表 + 清理任务，落对象存储要多一次上传下载 + 桶策略，都不划算
 *
 * ⚠️ 一旦将来上多实例，这里必须换成 Redis 或对象存储，否则票据在 A 实例签发、
 *    下载请求落到 B 实例就会 404。文件头已写清楚，改动前先看这段。
 */

interface Ticket {
  body: Buffer;
  name: string;
  mime: string;
  /** epoch ms */
  expiresAt: number;
  /** 已取次数，用于排障（不限制重复取，见下） */
  hits: number;
}

/** 票据有效期：120 秒。够慢网手机点开，又短到不会堆内存 */
const TTL_MS = 120_000;

/**
 * 为什么允许重复取而不是"取一次即焚"：
 * 移动网络下第一次 GET 可能超时重试，或者用户点了取消又点一次。
 * 一次即焚会让第二次变成 404，体验上就是"点了没反应"。
 * 120 秒窗口内重复取最多多消耗几十 KB 流量，比误伤划算。
 */
const MAX_TICKETS = 64;

@Injectable()
export class DownloadTicketService implements OnModuleDestroy {
  private readonly log = new Logger(DownloadTicketService.name);
  private readonly tickets = new Map<string, Ticket>();
  private timer: NodeJS.Timeout | null = null;

  constructor(@Optional() private readonly redis?: RedisService) {
    // 每 30 秒扫一次过期票据。unref 让它不阻止进程退出。
    this.timer = setInterval(() => this.sweep(), 30_000);
    this.timer.unref?.();
  }

  /** 签发票据，返回可直接放进 <a href> 的相对路径 */
  issue(body: Buffer, name: string, mime: string): { token: string; expiresAt: number } {
    this.sweep();
    // 兜底：极端情况下（有人写脚本狂点）不让 Map 无限涨
    if (this.tickets.size >= MAX_TICKETS) {
      const oldest = this.tickets.keys().next().value;
      if (oldest) this.tickets.delete(oldest);
    }
    const token = randomToken(24);
    const expiresAt = Date.now() + TTL_MS;
    this.tickets.set(token, { body, name, mime, expiresAt, hits: 0 });
    if (this.redis?.enabled) {
      const payload = JSON.stringify({
        body: body.toString('base64'),
        name,
        mime,
        expiresAt,
      });
      void this.redis.setEx(`cp:dl:ticket:${token}`, Math.ceil(TTL_MS / 1000), payload);
    }
    return { token, expiresAt };
  }

  /** 取票据；过期为 404（对外不区分"不存在"和"过期"，避免探测） */
  take(token: string): Ticket {
    const hit = this.tickets.get(token);
    if (!hit) throw new NotFoundException({ code: 'ticket_not_found', message: '下载链接已失效，请重新导出' });
    if (hit.expiresAt < Date.now()) {
      this.tickets.delete(token);
      throw new NotFoundException({ code: 'ticket_expired', message: '下载链接已过期，请重新导出' });
    }
    hit.hits += 1;
    return hit;
  }

  /** 多实例兼容取票据：优先命中本机内存，未命中且启用 Redis 时跨节点回查（一次性消费） */
  async takeAsync(token: string): Promise<Ticket> {
    const local = this.tickets.get(token);
    if (local) {
      // 本机取走即销毁；同时清掉 Redis 副本，防其它节点/重放再次取用
      this.tickets.delete(token);
      if (this.redis?.enabled) void this.redis.del(`cp:dl:ticket:${token}`);
      if (local.expiresAt < Date.now()) {
        throw new NotFoundException({ code: 'ticket_expired', message: '下载链接已过期，请重新导出' });
      }
      local.hits += 1;
      return local;
    }

    if (this.redis?.enabled) {
      // 原子 GET+DEL：一个票据在多实例间只能被取走一次
      const raw = await this.redis.takeOnce(`cp:dl:ticket:${token}`);
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as { body: string; name: string; mime: string; expiresAt: number };
          if (parsed.expiresAt < Date.now()) {
            await this.redis.del(`cp:dl:ticket:${token}`);
            throw new NotFoundException({ code: 'ticket_expired', message: '下载链接已过期，请重新导出' });
          }
          return {
            body: Buffer.from(parsed.body, 'base64'),
            name: parsed.name,
            mime: parsed.mime,
            expiresAt: parsed.expiresAt,
            hits: 1,
          };
        } catch (err) {
          if (err instanceof NotFoundException) throw err;
          this.log.warn(`解析 Redis 下载票据失败: ${(err as Error).message}`);
        }
      }
    }

    throw new NotFoundException({ code: 'ticket_not_found', message: '下载链接已失效，请重新导出' });
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.tickets.clear();
  }

  private sweep(): void {
    const now = Date.now();
    let removed = 0;
    for (const [token, t] of this.tickets) {
      if (t.expiresAt < now) {
        this.tickets.delete(token);
        removed += 1;
      }
    }
    if (removed > 0) this.log.debug(`清理过期下载票据 ${removed} 个，剩余 ${this.tickets.size}`);
  }
}
