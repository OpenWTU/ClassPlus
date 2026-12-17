import { Module } from '@nestjs/common';
import { DownloadController } from './download.controller';
import { DownloadTicketService } from './download-ticket.service';

/**
 * 直链下载票据。
 *
 * 独立成模块（而不是塞进 FileModule）的理由：
 * 考勤 Excel（CheckinModule）、以后的报名导出、成绩单等**动态生成**的文件
 * 都要用它，而它们都不该反向依赖 FileModule（FileModule 依赖 StorageService
 * 与 ACL，是班务区的语义，跟"临时吐一个 buffer"完全是两回事）。
 *
 * 谁签发：任何需要吐二进制给浏览器的模块，注入 `DownloadTicketService` 即可。
 * 谁消费：`DownloadController`（本模块自带的 @Public 端点）。
 */
@Module({
  controllers: [DownloadController],
  providers: [DownloadTicketService],
  exports: [DownloadTicketService],
})
export class DownloadModule {}