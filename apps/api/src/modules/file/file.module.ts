import { Module } from '@nestjs/common';
import { FileController } from './file.controller';
import { FileService } from './file.service';
import { WopanClient } from './wopan.client';
import { StorageService } from './storage.service';

/**
 * file 域模块：MinIO 对象存储 + 分片上传 + 编辑锁。
 * 契约见 docs/05-API契约.md 第 6 节；权限模型见 docs/spec/drive.md §2。
 * AuthModule 是 @Global 且导出 AuthService，这里无需重复 import。
 */
@Module({
  controllers: [FileController],
  providers: [FileService, StorageService, WopanClient],
  exports: [FileService, StorageService],
})
export class FileModule {}
