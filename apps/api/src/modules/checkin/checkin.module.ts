import { Module } from '@nestjs/common';
import { ActivityModule } from '../activity/activity.module';
import { ScoreModule } from '../score/score.module';
import { DownloadModule } from '../download/download.module';
import { CheckinController, MyCheckinController } from './checkin.controller';
import { CheckinService } from './checkin.service';
import { CheckinRiskService } from './checkin.risk';
import { PresenceController } from './presence.controller';
import { PresenceService } from './presence.service';

/**
 * checkin 域（契约 §3）。
 * 依赖 activity 域的 ActivityService（活动状态/策略/班级范围）与 ActivityRosterService（应到名单口径）。
 */
@Module({
  // ScoreModule：活动关闭后班委补签退，需要重跑结算让积分跟上
  // DownloadModule：考勤 Excel 导出改成「签发票据 → 直链下载」，见 exportXlsx
  imports: [ActivityModule, ScoreModule, DownloadModule],
  controllers: [CheckinController, MyCheckinController, PresenceController],
  providers: [CheckinService, CheckinRiskService, PresenceService],
  exports: [CheckinService],
})
export class CheckinModule {}
