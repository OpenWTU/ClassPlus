import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AppLogRetention } from './app.retention';

/**
 * App 支撑域（遥控开关 / 版本清单 / 日志）。
 *
 * 不依赖任何业务模块 —— 这正是它存在的价值：
 * 通知、签到、积分都不需要知道"有 App 这回事"，
 * 反向依赖会让以后想删掉 App 支持时牵连一片。
 */
@Module({
  controllers: [AppController],
  providers: [AppService, AppLogRetention],
  exports: [AppService],
})
export class AppModule {}