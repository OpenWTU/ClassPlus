import { Module } from '@nestjs/common';
import { ActivityModule } from '../activity/activity.module';
import { OverviewController } from './overview.controller';
import { OverviewService } from './overview.service';

/**
 * 管理总览 + 我的出勤率。
 *
 * 依赖 ActivityModule 而不是 CheckinModule：出勤率的分子分母都来自
 * 活动与名册（`ActivityService.assertOfficer/assertMember`、
 * `ActivityRosterService`），签到记录只通过 prisma 直接读，不绕道签到域。
 */
@Module({
  imports: [ActivityModule],
  controllers: [OverviewController],
  providers: [OverviewService],
  exports: [OverviewService],
})
export class OverviewModule {}
