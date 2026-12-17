import { Module } from '@nestjs/common';
import { SignupController } from './signup.controller';
import { SignupService } from './signup.service';

/**
 * signup 域（契约 §4 报名）。PrismaService 由全局 PrismaModule 提供。
 * 对外导出 SignupService，其它域需要名额快照时可注入（本域不反向依赖其它 module）。
 */
@Module({
  controllers: [SignupController],
  providers: [SignupService],
  exports: [SignupService],
})
export class SignupModule {}
