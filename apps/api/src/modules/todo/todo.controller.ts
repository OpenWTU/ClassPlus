import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { AuthContext } from '@classplus/shared';
import { Ctx } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import {
  createTodoSchema,
  listTodosQuerySchema,
  todoSummaryQuerySchema,
  todoWriteQuerySchema,
  updateTodoSchema,
} from './todo.dto';
import type {
  CreateTodoInput,
  ListTodosQuery,
  TodoSummaryQuery,
  TodoWriteQuery,
  UpdateTodoInput,
} from './todo.dto';
import { TodoService } from './todo.service';

/**
 * 待办域接口（契约 §8）。
 *
 * 声明顺序：`GET /todos/summary` 必须排在 `GET /todos/:id` 之前
 * （本域其实没有 `GET /todos/:id`，但保持这个顺序，后续加详情时不会被吃掉）。
 *
 * 守卫只判「已登录」：建待办的权限是 `kind` 相关（个人待办学生也能建），
 * 完成/重开按「指派对象或创建者」，都在 service 层逐条核。
 */
@Controller('todos')
export class TodoController {
  constructor(private readonly todos: TodoService) {}

  /** GET /todos?classCode&status&scope&page&size */
  @Get()
  list(@Query(new ZodPipe(listTodosQuerySchema)) query: ListTodosQuery, @Ctx() ctx: AuthContext) {
    return this.todos.list(query, ctx);
  }

  /** GET /todos/summary?classCode= → 工作台卡片 */
  @Get('summary')
  summary(@Query(new ZodPipe(todoSummaryQuerySchema)) query: TodoSummaryQuery, @Ctx() ctx: AuthContext) {
    return this.todos.summary(query.classCode, ctx);
  }

  /** POST /todos?classCode= */
  @Post()
  create(
    @Body(new ZodPipe(createTodoSchema)) dto: CreateTodoInput,
    @Query(new ZodPipe(todoWriteQuerySchema)) query: TodoWriteQuery,
    @Ctx() ctx: AuthContext,
  ) {
    return this.todos.create(dto, query.classCode, ctx);
  }

  /** PATCH /todos/:id —— 创建者 或 class_admin */
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(updateTodoSchema)) dto: UpdateTodoInput,
    @Ctx() ctx: AuthContext,
  ) {
    return this.todos.update(id, dto, ctx);
  }

  /** POST /todos/:id/done */
  @Post(':id/done')
  @HttpCode(200)
  done(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.todos.done(id, ctx);
  }

  /** POST /todos/:id/reopen */
  @Post(':id/reopen')
  @HttpCode(200)
  reopen(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.todos.reopen(id, ctx);
  }

  /** DELETE /todos/:id —— 创建者 或 class_admin，软取消 */
  @Delete(':id')
  remove(@Param('id') id: string, @Ctx() ctx: AuthContext) {
    return this.todos.remove(id, ctx);
  }
}
