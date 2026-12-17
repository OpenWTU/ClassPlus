import { Module } from '@nestjs/common';
import { ActivityModule } from '../activity/activity.module';
import { PushModule } from '../push/push.module';
import { NoticeController } from './notice.controller';
import { NoticeService } from './notice.service';

/**
 * notice 域（契约 §7）。
 * 依赖 activity 域的 ActivityRosterService：`totalMembers` 与已读名单的分母必须与签到/活动同一份名册口径。
 * PrismaService 由全局 PrismaModule 提供。
 */
@Module({
  imports: [ActivityModule, PushModule],
  controllers: [NoticeController],
  providers: [NoticeService],
  exports: [NoticeService],
})
export class NoticeModule {}
