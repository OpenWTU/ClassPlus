import { Module } from '@nestjs/common';
import { ScoreModule } from '../score/score.module';
import { ActivityController } from './activity.controller';
import { ActivityService } from './activity.service';
import { ActivityRosterService } from './roster.service';

/**
 * activity 域（契约 §2）。
 * 导出 ActivityService / ActivityRosterService 给 checkin 域复用：
 * 签到要判活动状态、策略与班级范围，名册口径也必须只有一份。
 * imports ScoreModule 是为了活动关闭时自动结算（SettleService.settleAuto）。
 */
@Module({
  imports: [ScoreModule],
  controllers: [ActivityController],
  providers: [ActivityService, ActivityRosterService],
  exports: [ActivityService, ActivityRosterService],
})
export class ActivityModule {}
