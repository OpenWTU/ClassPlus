import { Module } from '@nestjs/common';
import { PushController } from './push.controller';
import { PushService } from './push.service';
import { CheckinReminderService } from './checkin-reminder.service';

/**
 * 推送底座（S0）。
 *
 * `PushService` 导出给 notice / checkin 等域调用：
 * 业务侧只写一句 `notify(sno, {title, body, path})`，
 * 不关心目标是 Android、iOS 还是鸿蒙。
 */
@Module({
  controllers: [PushController],
  providers: [PushService, CheckinReminderService],
  exports: [PushService],
})
export class PushModule {}
