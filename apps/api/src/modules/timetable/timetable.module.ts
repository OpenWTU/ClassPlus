import { Module } from '@nestjs/common';
import { TimetableController } from './timetable.controller';
import { TimetableService } from './timetable.service';

/**
 * timetable 域（契约 §9）。
 * PrismaService 由 @Global 的 PrismaModule 注入，这里不重复 import。
 * 导出 TimetableService：文件/通知等域若要读「今日第几节」可直接复用，别再造第二套周次口径。
 */
@Module({
  controllers: [TimetableController],
  providers: [TimetableService],
  exports: [TimetableService],
})
export class TimetableModule {}
