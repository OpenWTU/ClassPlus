import { Body, Controller, Delete, Get, Post } from '@nestjs/common';
import type { AuthContext } from '@classplus/shared';
import { Ctx, Public } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { subscribeSchema, unsubscribeSchema } from './push.dto';
import type { SubscribeInput, UnsubscribeInput } from './push.dto';
import { PushService } from './push.service';

/**
 * 推送底座路由。
 *
 * 全部在登录态内：订阅必须绑定到一个真实学号，
 * 否则谁都能往别人的设备上推东西。
 */
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  /**
   * GET /push/vapid-public-key
   *
   * 前端订阅前要这个公钥来生成密钥对。**没配置时返回空串而不是 404** ——
   * 前端据此隐藏「开启通知」开关，而不是弹一个错误。
   */
  /**
   * 公钥**必须公开**：VAPID 公钥本来就是给所有人看的（它就写在
   * `navigator.serviceWorker` 的订阅参数里），而且未登录页也要能探测
   * 「这个部署支不支持推送」。加鉴权只会让调用方多写一段容错。
   */
  @Public()
  @Get('vapid-public-key')
  publicKey(): { publicKey: string } {
    return { publicKey: this.push.vapidPublicKey() };
  }

  /** POST /push/subscribe —— 登记（幂等，按 deviceId 覆盖） */
  @Post('subscribe')
  subscribe(
    @Body(new ZodPipe(subscribeSchema)) body: SubscribeInput,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.push.subscribe(ctx, body);
  }

  /** DELETE /push/subscribe —— 用户关掉通知或 token 失效 */
  @Delete('subscribe')
  unsubscribe(
    @Body(new ZodPipe(unsubscribeSchema)) body: UnsubscribeInput,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.push.unsubscribe(ctx, body.deviceId);
  }
}
