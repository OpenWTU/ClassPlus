import { Module } from '@nestjs/common';
import { PushModule } from '../push/push.module';
import { LeaveService } from './leave.service';
import { ScoreController } from './score.controller';
import { ScoreService } from './score.service';
import { SettleService } from './settle.service';

/**
 * score 域（契约 §5 积分 + 请假）。PrismaService 由全局 PrismaModule 提供。
 * 结算口径集中在 SettleService.buildPlan/readPolicy —— 全仓只允许这一处。
 */
@Module({
  imports: [PushModule],
  controllers: [ScoreController],
  providers: [ScoreService, SettleService, LeaveService],
  exports: [ScoreService, SettleService, LeaveService],
})
export class ScoreModule {}
