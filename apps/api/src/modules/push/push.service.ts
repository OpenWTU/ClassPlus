import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthContext } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { isKnownPushEndpoint } from './push.dto';

/**
 * 推送底座 —— **业务代码只调 `notify()`，永不 import 任何平台 SDK。**
 *
 * ## 为什么要有这一层
 *
 * Android 现在的实时性靠 `PresenceForegroundService` 每 60 秒轮询一次：
 * 费电，且用户退到后台就被系统掐掉。每加一个平台就要再写一套轮询，
 * 这套东西会把电池和耐心一起耗光。
 *
 * 统一成「设备登记 + 通道分发」之后：
 *   · 业务侧只有一句 `push.notify(sno, { title, body, path })`
 *   · 通道故障只影响对应平台，不影响业务逻辑
 *   · 加鸿蒙/小程序 = 加一个 Channel 实现，业务零改动
 *
 * ## 通道现状
 *
 * | 通道 | 状态 | 依赖 |
 * |---|---|---|
 * | Web Push（含 iOS 主屏 PWA，走 APNs） | **可用** | 自签 VAPID 密钥，无需第三方账号 |
 * | FCM（Android 原生） | 待接入 | 需 Google 服务账号；国内机型还要厂商通道 |
 * | Push Kit（鸿蒙） | 待接入 | 需华为 AGC 项目 |
 *
 * 待接入的通道**不会静默失败**：`notify()` 的返回体会带 `skipped` 原因，
 * 由调用方决定是否退回轮询，而不是假装发出去了。
 */

/** 一次投递的结果，按通道汇总 */
interface PushDeviceRow {
  id: bigint;
  platform: string;
  pushEndpoint: string | null;
  pushP256dh: string | null;
  pushAuth: string | null;
  pushToken: string | null;
  pushFailCount: number;
  pushBoundAt: Date | null;
}

export interface NotifyResult {
  /** 真正投递成功的设备数 */
  sent: number;
  /** 没有可用通道而跳过的设备数 */
  skipped: number;
  /** 投递失败并已累计失败次数的设备数 */
  failed: number;
  /** 每个跳过的原因，便于排障（例如 `web_push_not_configured`） */
  reasons: string[];
}

/**
 * 组装 Web Push 的正文（**纯函数**，便于单测）。
 *
 * 必须同时给 `url` 与 `path`：
 *   · `public/sw.js` 读 `payload.url` 决定 notificationclick 跳哪
 *   · 原生通道将来读 `path`
 * 少给一个就会出现"点通知永远跳到默认页"这种沉默错误 —— 所以这里锁一条断言。
 */
export function buildWebPushBody(payload: NotifyPayload): string {
  return JSON.stringify({
    title: payload.title,
    body: payload.body,
    /* 唯一字段名：`public/sw.js` 的 notificationclick 读 `url` */
    url: payload.path ?? '/',
    kind: payload.kind ?? 'notice',
  });
}

export interface NotifyPayload {
  title: string;
  body: string;
  /**
   * 点开通知要落在哪里，相对路径（`/signup`）。
   *
   * **这是六端统一的深链契约**：服务端只说"去 /signup"，
   * Android 翻译成 `open_path` extra、Web 翻译成 `location.href`、
   * iOS 走 PWA 的 `notificationclick`。业务代码不关心壳。
   */
  path?: string;
  /** 通知类型，客户端可据此决定图标与分组 */
  kind?: string;
}

/** 连续失败多少次就把订阅清掉 */
const MAX_FAILS = 3;

@Injectable()
export class PushService {
  private readonly log = new Logger(PushService.name);
  /** web-push 实例；VAPID 没配时为 null */
  private webPush: typeof import('web-push') | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    this.initWebPush();
  }

  /**
   * 初始化 Web Push。
   *
   * VAPID 密钥是**自签**的：没有第三方账号、没有账号额度，
   * 只需要一对公私钥。所以这是唯一一个「今天就能真跑」的通道，
   * 也是 iOS 主屏 PWA 唯一的推送路径（走 APNs，不依赖 GMS）。
   *
   * 没配密钥时不抛错，只把通道标成不可用 —— 开发环境不该因为缺密钥起不来。
   */
  private initWebPush(): void {
    const publicKey = this.config.get<string>('VAPID_PUBLIC_KEY') ?? '';
    const privateKey = this.config.get<string>('VAPID_PRIVATE_KEY') ?? '';
    const subject = this.config.get<string>('VAPID_SUBJECT') ?? 'mailto:admin@example.com';
    if (!publicKey || !privateKey) {
      this.log.warn('未配置 VAPID 密钥，Web Push 通道不可用（轮询兜底仍然工作）');
      return;
    }
    try {
      // 运行时 require：没装 web-push 的环境（例如纯 API 单测）不该因此崩掉
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const webpush = require('web-push') as typeof import('web-push');
      webpush.setVapidDetails(subject, publicKey, privateKey);
      this.webPush = webpush;
    } catch (err) {
      this.log.warn(`web-push 初始化失败：${(err as Error).message}`);
    }
  }

  /** 前端订阅前需要的公钥（订阅时浏览器要它来生成密钥对） */
  vapidPublicKey(): string {
    return this.config.get<string>('VAPID_PUBLIC_KEY') ?? '';
  }

  /**
   * 登记设备订阅。
   *
   * 同一台设备重复调用是**幂等**的：按 `deviceId` 覆盖，不新增行 ——
   * 浏览器每次 `subscribe()` 都可能换 endpoint，旧的必须作废，
   * 否则一台设备会堆出十几条死订阅，通知就变成轰炸。
   */
  async subscribe(
    ctx: AuthContext,
    input: {
      platform: string;
      deviceId: string;
      appVersionCode?: number;
      /** Web Push 三件套 */
      subscription?: { endpoint: string; p256dh: string; auth: string };
      /** 原生推送令牌 */
      token?: string;
    },
  ): Promise<{ ok: true; hasWebPush: boolean; hasToken: boolean }> {
    const data = {
      platform: input.platform,
      personSno: ctx.user.sno,
      appVersionCode: input.appVersionCode ?? 0,
      lastSeenAt: new Date(),
      pushFailCount: 0,
      pushBoundAt: new Date(),
      pushEndpoint: input.subscription?.endpoint ?? null,
      pushP256dh: input.subscription?.p256dh ?? null,
      pushAuth: input.subscription?.auth ?? null,
      pushToken: input.token ?? null,
    };

    await this.prisma.appDevice.upsert({
      where: { deviceId: input.deviceId },
      create: { deviceId: input.deviceId, ...data },
      update: data,
    });

    return {
      ok: true,
      hasWebPush: Boolean(input.subscription?.endpoint),
      hasToken: Boolean(input.token),
    };
  }

  /** 取消订阅（用户关掉通知，或 token 失效） */
  async unsubscribe(ctx: AuthContext, deviceId: string): Promise<{ ok: true }> {
    await this.prisma.appDevice.updateMany({
      where: { deviceId, personSno: ctx.user.sno },
      data: {
        pushEndpoint: null,
        pushP256dh: null,
        pushAuth: null,
        pushToken: null,
        pushBoundAt: null,
        pushFailCount: 0,
      },
    });
    return { ok: true };
  }

  /**
   * 给一个人推一条通知。
   *
   * 设计要点：
   *   1. **一个人可能有多台设备**，全部投递（手机 + 平板 + 电脑），互不顶号
   *   2. 单台失败不影响其它台；连续失败 3 次自动清订阅，避免给死 token 反复投
   *   3. **永不抛异常** —— 推送是旁路，它挂了不该让"发通知"这个动作失败
   */
  async notify(sno: string, payload: NotifyPayload): Promise<NotifyResult> {
    const result: NotifyResult = { sent: 0, skipped: 0, failed: 0, reasons: [] };
    let devices: PushDeviceRow[] = [];
    try {
      devices = await this.prisma.appDevice.findMany({
        where: {
          personSno: sno,
          OR: [{ pushEndpoint: { not: null } }, { pushToken: { not: null } }],
        },
        select: {
          id: true,
          platform: true,
          pushEndpoint: true,
          pushP256dh: true,
          pushAuth: true,
          pushToken: true,
          pushFailCount: true,
          pushBoundAt: true,
        },
      });
    } catch (err) {
      // 推送是旁路，连设备查询失败也不能把「发通知」主流程带崩
      result.failed += 1;
      result.reasons.push(`device_query_failed:${(err as Error).message.slice(0, 80)}`);
      this.log.warn(`查询推送设备失败（sno=${sno}）：${(err as Error).message}`);
      return result;
    }
    await Promise.all(
      devices.map(async (d) => {
        try {
          if (d.pushEndpoint && d.pushP256dh && d.pushAuth) {
            /*
              部署没配 VAPID 只是「通道暂不可用」，不是设备订阅失效。
              以前这里直接走 sendWebPush 抛错，连续 3 次通知就会把用户的
              有效订阅清掉；配置恢复后必须重新订阅才能收到推送。
              与原生通道一样按 skipped 返回，且不累计设备失败次数。
            */
            if (!this.webPush) {
              result.skipped += 1;
              const reason = 'web_push_not_configured';
              if (!result.reasons.includes(reason)) result.reasons.push(reason);
              return;
            }
            await this.sendWebPush(d, payload);
            result.sent += 1;
            await this.clearFails(d.id);
            return;
          }
          if (d.pushToken) {
            /*
              原生通道还没接（FCM / Push Kit 都要第三方账号）。
              这里明确「跳过」而不是假装成功：调用方看到 skipped>0
              就知道该退回轮询，而不是以为用户会收到。
            */
            result.skipped += 1;
            const reason = `native_push_not_configured:${d.platform}`;
            if (!result.reasons.includes(reason)) result.reasons.push(reason);
            return;
          }
          result.skipped += 1;
        } catch (err) {
          result.failed += 1;
          result.reasons.push(`failed:${d.platform}:${(err as Error).message.slice(0, 80)}`);
          /*
            失败计数清理是旁路：设备行被并发删除时 update 会抛 P2025，
            不能让它冒泡到 Promise.all 把整批推送变成 reject。
          */
          try {
            await this.bumpFails(d);
          } catch (cleanupError) {
            this.log.warn(`记录推送失败次数失败（设备 ${d.id}）：${(cleanupError as Error).message}`);
          }
        }
      }),
    );
    return result;
  }

  /**
   * 给一批人推同一条（发班级通知用）。
   *
   * 逐个 `notify` 会让 31 个人串行查 31 次设备，改成一次 IN 查询 + 内存分组。
   * 仍然保持「单个失败不影响整体」，并且**永不抛异常**。
   */
  async notifyMany(snos: string[], payload: NotifyPayload): Promise<NotifyResult> {
    const list = [...new Set(snos.filter(Boolean))];
    const total: NotifyResult = { sent: 0, skipped: 0, failed: 0, reasons: [] };
    if (list.length === 0) return total;

    let devices: PushDeviceRow[] = [];
    try {
      devices = await this.prisma.appDevice.findMany({
        where: {
          personSno: { in: list },
          OR: [{ pushEndpoint: { not: null } }, { pushToken: { not: null } }],
        },
        select: {
          id: true,
          platform: true,
          pushEndpoint: true,
          pushP256dh: true,
          pushAuth: true,
          pushToken: true,
          pushFailCount: true,
          pushBoundAt: true,
        },
      });
    } catch (err) {
      total.failed += 1;
      total.reasons.push(`device_query_failed:${(err as Error).message.slice(0, 80)}`);
      this.log.warn(`批量查询推送设备失败（${list.length} 人）：${(err as Error).message}`);
      return total;
    }

    await Promise.all(
      devices.map(async (d) => {
        try {
          if (d.pushEndpoint && d.pushP256dh && d.pushAuth) {
            /* 同 notify：没配 VAPID 属于通道不可用，不能累计失败清掉订阅 */
            if (!this.webPush) {
              total.skipped += 1;
              const reason = 'web_push_not_configured';
              if (!total.reasons.includes(reason)) total.reasons.push(reason);
              return;
            }
            await this.sendWebPush(d, payload);
            total.sent += 1;
            await this.clearFails(d.id);
            return;
          }
          if (d.pushToken) {
            total.skipped += 1;
            const reason = `native_push_not_configured:${d.platform}`;
            if (!total.reasons.includes(reason)) total.reasons.push(reason);
            return;
          }
          total.skipped += 1;
        } catch (err) {
          total.failed += 1;
          total.reasons.push(`failed:${d.platform}:${(err as Error).message.slice(0, 80)}`);
          try {
            await this.bumpFails(d);
          } catch (cleanupError) {
            this.log.warn(`记录推送失败次数失败（设备 ${d.id}）：${(cleanupError as Error).message}`);
          }
        }
      }),
    );
    return total;
  }

  private async sendWebPush(
    device: { id: bigint; pushEndpoint: string | null; pushP256dh: string | null; pushAuth: string | null },
    payload: NotifyPayload,
  ): Promise<void> {
    if (!this.webPush) throw new Error('web_push_not_configured');
    /*
      订阅登记时已校验，但校验上线前可能已有任意 URL 落库，或 endpoint 被
      旧版本客户端写入。真正发请求前再验一次，避免历史数据继续组成 SSRF。
    */
    if (!device.pushEndpoint || !isKnownPushEndpoint(device.pushEndpoint)) {
      throw new Error('web_push_endpoint_not_allowed');
    }
    const body = buildWebPushBody(payload);
    await this.webPush.sendNotification(
      {
        endpoint: device.pushEndpoint,
        keys: { p256dh: device.pushP256dh as string, auth: device.pushAuth as string },
      },
      body,
      /* 通知必须让 SW 立刻醒：TTL 10 分钟，低优先级省电 */
      { TTL: 600, urgency: 'normal' },
    );
  }

  private async clearFails(id: bigint): Promise<void> {
    await this.prisma.appDevice.updateMany({
      where: { id, pushFailCount: { gt: 0 } },
      data: { pushFailCount: 0 },
    });
  }

  /** 失败累计到上限就清空订阅（浏览器/系统已经把它作废了） */
  private async bumpFails(device: {
    id: bigint;
    pushEndpoint: string | null;
    pushP256dh: string | null;
    pushAuth: string | null;
    pushBoundAt: Date | null;
  }): Promise<void> {
    /*
      用数据库自增而不是 d.pushFailCount + 1：多条通知并发失败时，
      读到的旧计数会让多个请求写回同一个值，失败次数永远到不了上限。
    */
    const updated = await this.prisma.appDevice.update({
      /*
        计数和清理都必须绑定到「发起投递时的那份订阅」。只按设备 id 更新时，
        用户重新订阅并清零计数后，旧订阅的在途失败仍会累加，三次就能把
        刚建立的新订阅清掉。endpoint/keys/pushBoundAt 任一变化都不再命中。
      */
      where: {
        id: device.id,
        pushEndpoint: device.pushEndpoint,
        pushP256dh: device.pushP256dh,
        pushAuth: device.pushAuth,
        pushBoundAt: device.pushBoundAt,
      },
      data: { pushFailCount: { increment: 1 } },
      select: { pushFailCount: true },
    });
    if (updated.pushFailCount < MAX_FAILS) return;
    /*
      清订阅必须带条件：失败期间用户可能重新订阅（subscribe 会把计数归零、
      写入新 endpoint），无条件清空会把刚建立的新订阅一起删掉。
    */
    const cleared = await this.prisma.appDevice.updateMany({
      where: {
        id: device.id,
        pushEndpoint: device.pushEndpoint,
        pushP256dh: device.pushP256dh,
        pushAuth: device.pushAuth,
        pushBoundAt: device.pushBoundAt,
        pushFailCount: { gte: MAX_FAILS },
      },
      data: {
        pushFailCount: 0,
        pushEndpoint: null,
        pushP256dh: null,
        pushAuth: null,
        pushToken: null,
        pushBoundAt: null,
      },
    });
    if (cleared.count > 0) this.log.warn(`设备 ${device.id} 连续失败 ${MAX_FAILS} 次，已清空订阅`);
  }
}
