import { Global, Module } from '@nestjs/common';
import { DistributedLockService } from './distributed-lock';
import { RedisService } from './redis.service';

/**
 * 全局基础设施模块：向全站模块按需提供 `RedisService` 与 `DistributedLockService`。
 */
@Global()
@Module({
  providers: [RedisService, DistributedLockService],
  exports: [RedisService, DistributedLockService],
})
export class InfraModule {}
