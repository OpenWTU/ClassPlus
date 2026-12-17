import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { RealtimeGateway } from './realtime.gateway';
import { RealtimeBuffer } from './realtime.buffer';
import { RealtimePublisher } from './realtime.publisher';

/**
 * 实时推送模块。
 *
 * `@Global()` 是因为发布端会被多个业务模块用到（通知，以后可能还有
 * 签到窗口变化、审批结果）。让它们 import 一次到处可用，比每个模块
 * 各自 import `RealtimeModule` 要少很多噪音。
 *
 * 注意：全局模块**只提供 provider**，不提供任何 HTTP 路由，
 * 所以不会影响 `AppVersionGuard` 的白名单判断。
 */
@Global()
@Module({
  imports: [AuthModule],
  providers: [RealtimeBuffer, RealtimePublisher, RealtimeGateway],
  exports: [RealtimePublisher],
})
export class RealtimeModule {}
