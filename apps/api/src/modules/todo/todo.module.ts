import { Module } from '@nestjs/common';
import { TodoController } from './todo.controller';
import { TodoService } from './todo.service';

/**
 * todo 域（契约 §8）。纯本班数据，不需要复用其它域服务；PrismaService 由全局 PrismaModule 提供。
 */
@Module({
  controllers: [TodoController],
  providers: [TodoService],
  exports: [TodoService],
})
export class TodoModule {}
