import { Module } from '@nestjs/common';
import { CheckinModule } from '../checkin/checkin.module';
import { FileModule } from '../file/file.module';
import { TimetableModule } from '../timetable/timetable.module';
import { ArchiveService } from './archive.service';
import { ArchiveController } from './archive.controller';

/**
 * 签到归档域。
 *
 * 依赖 CheckinModule（导出逻辑）与 FileModule（对象存储），
 * 自己只负责「什么时候归档、归档到哪」。
 */
@Module({
  imports: [CheckinModule, FileModule, TimetableModule],
  controllers: [ArchiveController],
  providers: [ArchiveService],
  exports: [ArchiveService],
})
export class ArchiveModule {}
