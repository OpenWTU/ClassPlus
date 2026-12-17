import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Todo } from '@classplus/db';
import { Prisma } from '@classplus/db';
import type { AuthContext, Paged } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import {
  assertOfficer,
  assertMember,
  bigId,
  resolveClassCode,
  scopeForAll,
  scopeForRead,
} from '../../common/access';
import type { CreateTodoInput, ListTodosQuery, UpdateTodoInput } from './todo.dto';
import { serializeTodo, type TodoItem } from './todo.mapper';

/**
 * 待办域服务（契约 §8）。
 *
 * 权限矩阵（全部在 service 层逐条核，守卫只兜「登录」）：
 * - 建：`kind=personal` 只能给自己；`kind=class` 需该班 class_officer。
 * - 改：创建者 或 class_admin。
 * - 完成/重开：指派对象 或 创建者；`kind=class` 且 `assigneeSno=null`（全班待办）任何班级成员都能完成。
 * - 取消：创建者 或 class_admin（软取消，`status=cancelled`）。
 *
 * 口径：
 * - `overdue` 由后端算（mapper.isOverdue），前端不自己比时间。
 * - 列表的 assignee/creator 姓名一次 IN 查询批量取，不按行查库。
 * - 审计 `targetType='todo'`。
 */

const NAME_IN_LIMIT = 500;

export interface TodoSummary {
  mine: { open: number; overdue: number; done: number };
  class: { open: number; overdue: number };
}

@Injectable()
export class TodoService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------- 取数

  private async findTodoOrThrow(rawId: string): Promise<Todo> {
    const id = bigId(rawId, '待办 ID', 'bad_todo_id');
    const todo = await this.prisma.todo.findUnique({ where: { id } });
    if (!todo) throw new NotFoundException({ code: 'todo_not_found', message: '待办不存在' });
    return todo;
  }

  /** 学号 → 姓名（一次 IN 查询，缺人回退学号） */
  private async nameMap(snos: (string | null)[]): Promise<Map<string, string>> {
    const uniq = [...new Set(snos.filter((s): s is string => !!s))].slice(0, NAME_IN_LIMIT);
    if (uniq.length === 0) return new Map();
    const rows = await this.prisma.person.findMany({
      where: { sno: { in: uniq } },
      select: { sno: true, name: true },
    });
    return new Map(rows.map((r) => [r.sno, r.name]));
  }

  /** 单条序列化用的姓名（只在详情类返回里用到，一次查询拿两条） */
  private async namesOf(todo: Todo): Promise<{ assigneeName: string | null; createdByName: string }> {
    const map = await this.nameMap([todo.assigneeSno, todo.createdBySno]);
    return {
      assigneeName: todo.assigneeSno ? (map.get(todo.assigneeSno) ?? todo.assigneeSno) : null,
      createdByName: map.get(todo.createdBySno) ?? todo.createdBySno,
    };
  }

  /** 「我的待办」口径：指派给我 + 全班待办（assigneeSno=null 的 class 待办） */
  private mineFilter(sno: string): Prisma.TodoWhereInput {
    return { OR: [{ assigneeSno: sno }, { kind: 'class', assigneeSno: null }] };
  }

  private buildListWhere(query: ListTodosQuery, ctx: AuthContext): Prisma.TodoWhereInput {
    const where: Prisma.TodoWhereInput = {};

    if (query.scope === 'all') {
      const scope = scopeForAll(ctx, query.classCode);
      if (scope !== null) where.classCode = { in: scope };
    } else {
      const scope = scopeForRead(ctx, query.classCode);
      if (scope !== null) where.classCode = { in: scope };
      if (query.scope === 'class') where.kind = 'class';
      else Object.assign(where, this.mineFilter(ctx.user.sno));
    }

    if (query.status) where.status = query.status;
    return where;
  }

  // ---------------------------------------------------------------- 列表

  async list(query: ListTodosQuery, ctx: AuthContext): Promise<Paged<TodoItem>> {
    const where = this.buildListWhere(query, ctx);
    const skip = (query.page - 1) * query.size;

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.todo.count({ where }),
      this.prisma.todo.findMany({
        where,
        // 到期近的在前（无截止时间的垫底），同截止时间按优先级
        orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }, { priority: 'desc' }, { id: 'desc' }],
        skip,
        take: query.size,
      }),
    ]);

    const names = await this.nameMap(rows.flatMap((r) => [r.assigneeSno, r.createdBySno]));
    const now = new Date();

    return {
      items: rows.map((row) =>
        serializeTodo(
          row,
          {
            assigneeName: row.assigneeSno ? (names.get(row.assigneeSno) ?? row.assigneeSno) : null,
            createdByName: names.get(row.createdBySno) ?? row.createdBySno,
          },
          now,
        ),
      ),
      total,
      page: query.page,
      size: query.size,
    };
  }

  // ---------------------------------------------------------------- 工作台卡片

  async summary(classCodeRaw: string | undefined, ctx: AuthContext): Promise<TodoSummary> {
    const scope = scopeForRead(ctx, classCodeRaw);
    const now = new Date();
    const base: Prisma.TodoWhereInput = scope === null ? {} : { classCode: { in: scope } };

    const mineWhere: Prisma.TodoWhereInput = { ...base, ...this.mineFilter(ctx.user.sno) };
    const classWhere: Prisma.TodoWhereInput = { ...base, kind: 'class' };

    // 四条聚合各自一条 SQL：status 分布 + overdue 计数
    const [mineGroups, mineOverdue, classGroups, classOverdue] = await Promise.all([
      this.prisma.todo.groupBy({ by: ['status'], where: mineWhere, _count: { _all: true } }),
      this.prisma.todo.count({ where: { ...mineWhere, status: 'open', dueAt: { lt: now } } }),
      this.prisma.todo.groupBy({ by: ['status'], where: classWhere, _count: { _all: true } }),
      this.prisma.todo.count({ where: { ...classWhere, status: 'open', dueAt: { lt: now } } }),
    ]);

    const pick = (groups: { status: string; _count: { _all: number } }[], status: string) =>
      groups.find((g) => g.status === status)?._count._all ?? 0;

    return {
      mine: { open: pick(mineGroups, 'open'), overdue: mineOverdue, done: pick(mineGroups, 'done') },
      class: { open: pick(classGroups, 'open'), overdue: classOverdue },
    };
  }

  // ---------------------------------------------------------------- 创建

  async create(dto: CreateTodoInput, classCodeRaw: string | undefined, ctx: AuthContext): Promise<TodoItem> {
    const classCode = resolveClassCode(ctx, classCodeRaw);
    assertMember(classCode, ctx);

    const kind = dto.kind;
    let assigneeSno = dto.assigneeSno ?? null;

    if (kind === 'personal') {
      // 个人待办只能给自己建；前端不传 assignee 时默认落自己
      if (assigneeSno && assigneeSno !== ctx.user.sno) {
        throw new ForbiddenException({
          code: 'assignee_not_self',
          message: '个人待办只能指派给自己',
        });
      }
      assigneeSno = ctx.user.sno;
    } else {
      assertOfficer(classCode, ctx);
      if (assigneeSno) await this.assertActiveMember(classCode, assigneeSno);
      // assigneeSno=null 表示「全班待办」
    }

    const created = await this.prisma.todo.create({
      data: {
        classCode,
        title: dto.title,
        description: dto.description ?? null,
        kind,
        assigneeSno,
        dueAt: dto.dueAt ?? null,
        priority: dto.priority,
        status: 'open',
        createdBySno: ctx.user.sno,
      },
    });

    await this.audit(ctx, 'todo.create', String(created.id), {
      classCode,
      title: created.title,
      kind,
      assigneeSno,
      dueAt: created.dueAt,
      priority: created.priority,
    });

    /* 指派给别人的班级待办也要返回对方姓名，而不是回退成学号 */
    const names = await this.nameMap([assigneeSno, ctx.user.sno]);
    return serializeTodo(created, {
      assigneeName: assigneeSno ? (names.get(assigneeSno) ?? assigneeSno) : null,
      createdByName: names.get(ctx.user.sno) ?? ctx.user.name,
    });
  }

  // ---------------------------------------------------------------- 更新

  async update(rawId: string, dto: UpdateTodoInput, ctx: AuthContext): Promise<TodoItem> {
    const todo = await this.findTodoOrThrow(rawId);
    assertMember(todo.classCode, ctx);
    this.assertCreatorOrAdmin(todo, ctx);
    if (todo.status === 'cancelled') {
      throw new BadRequestException({ code: 'todo_cancelled', message: '待办已取消，无法修改' });
    }

    const data: Prisma.TodoUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.dueAt !== undefined) data.dueAt = dto.dueAt;
    if (dto.priority !== undefined) data.priority = dto.priority;

    const updated = await this.prisma.todo.update({ where: { id: todo.id }, data });

    await this.audit(
      ctx,
      'todo.update',
      String(todo.id),
      { title: updated.title, description: updated.description, dueAt: updated.dueAt, priority: updated.priority },
      { title: todo.title, description: todo.description, dueAt: todo.dueAt, priority: todo.priority },
    );

    return serializeTodo(updated, await this.namesOf(updated));
  }

  // ---------------------------------------------------------------- 完成 / 重开

  async done(rawId: string, ctx: AuthContext): Promise<TodoItem> {
    const todo = await this.findTodoOrThrow(rawId);
    assertMember(todo.classCode, ctx);
    this.assertCanToggle(todo, ctx);

    let current = todo;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (current.status === 'cancelled') {
        throw new BadRequestException({ code: 'todo_cancelled', message: '待办已取消，无法完成' });
      }
      if (current.status === 'done') {
        // 幂等：已被其他请求完成时不覆盖第一人的 doneAt/doneBySno
        return serializeTodo(current, await this.namesOf(current));
      }
      try {
        /*
          status 放进 where 条件做 CAS：并发「完成」只有一个能从 open → done。
          P2025 后必须重读并重试：若该请求失败的瞬间另一人又重开了待办，
          直接返回成功会把仍为 open 的待办误报成已完成。
        */
        const updated = await this.prisma.todo.update({
          where: { id: todo.id, status: 'open' },
          data: { status: 'done', doneAt: new Date(), doneBySno: ctx.user.sno },
        });
        await this.audit(ctx, 'todo.done', String(todo.id), {
          title: updated.title,
          doneAt: updated.doneAt,
          doneBySno: updated.doneBySno,
        });
        return serializeTodo(updated, await this.namesOf(updated));
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2025') {
          throw error;
        }
        current = await this.findTodoOrThrow(rawId);
      }
    }
    throw new ConflictException({ code: 'todo_state_conflict', message: '待办状态已变化，请重试' });
  }

  async reopen(rawId: string, ctx: AuthContext): Promise<TodoItem> {
    const todo = await this.findTodoOrThrow(rawId);
    assertMember(todo.classCode, ctx);
    this.assertCanToggle(todo, ctx);

    let current = todo;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (current.status === 'cancelled') {
        throw new BadRequestException({ code: 'todo_cancelled', message: '待办已取消，无法重开' });
      }
      if (current.status === 'open') {
        return serializeTodo(current, await this.namesOf(current));
      }
      try {
        /* 同 done：只有仍处于 done 的那一个请求执行重开；CAS 失败后重读重试 */
        const updated = await this.prisma.todo.update({
          where: { id: todo.id, status: 'done' },
          data: { status: 'open', doneAt: null, doneBySno: null },
        });
        await this.audit(ctx, 'todo.reopen', String(todo.id), { title: updated.title, status: 'open' });
        return serializeTodo(updated, await this.namesOf(updated));
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2025') {
          throw error;
        }
        current = await this.findTodoOrThrow(rawId);
      }
    }
    throw new ConflictException({ code: 'todo_state_conflict', message: '待办状态已变化，请重试' });
  }

  // ---------------------------------------------------------------- 取消

  async remove(rawId: string, ctx: AuthContext) {
    const todo = await this.findTodoOrThrow(rawId);
    assertMember(todo.classCode, ctx);
    this.assertCreatorOrAdmin(todo, ctx);

    if (todo.status !== 'cancelled') {
      await this.prisma.todo.update({ where: { id: todo.id }, data: { status: 'cancelled' } });
    }
    await this.audit(ctx, 'todo.delete', String(todo.id), { title: todo.title, status: 'cancelled' });
    return { ok: true, id: String(todo.id), status: 'cancelled' };
  }

  // ---------------------------------------------------------------- 内部

  /** 创建者 或 班委（2026-12-06 改：原来只有 class_admin 能动别人的待办） */
  private assertCreatorOrAdmin(todo: Todo, ctx: AuthContext): void {
    if (todo.createdBySno === ctx.user.sno) return;
    assertOfficer(todo.classCode, ctx);
  }

  /** 完成/重开：指派对象 或 创建者；全班待办（class + 无指派）任何成员都能动 */
  private assertCanToggle(todo: Todo, ctx: AuthContext): void {
    if (todo.createdBySno === ctx.user.sno) return;
    if (todo.assigneeSno && todo.assigneeSno === ctx.user.sno) return;
    if (todo.kind === 'class' && !todo.assigneeSno) return; // 全班待办
    throw new ForbiddenException({
      code: 'insufficient_role',
      message: '只有指派对象或创建者可以操作该待办',
    });
  }

  /** kind=class 指派时必须指派给该班 active 成员 */
  private async assertActiveMember(classCode: string, sno: string): Promise<void> {
    const unit = await this.prisma.orgUnit.findFirst({
      where: { code: classCode, type: 'class' },
      select: { id: true },
    });
    if (!unit) throw new BadRequestException({ code: 'class_not_found', message: '班级不存在' });

    const person = await this.prisma.person.findUnique({
      where: { sno },
      select: { id: true, status: true },
    });
    if (!person) {
      throw new BadRequestException({ code: 'assignee_not_found', message: '指派对象不存在' });
    }
    /*
      离班只改 person.status，membership 可能仍是 active；名册口径
      （ActivityRosterService.roster/memberCounts）会把 left 的人排除，
      指派校验也必须一致，否则会把班级待办派给已离班的人。
    */
    if (person.status === 'left') {
      throw new BadRequestException({
        code: 'assignee_not_in_class',
        message: '指派对象不是该班级的在册成员',
      });
    }
    const membership = await this.prisma.membership.findUnique({
      where: { personId_orgUnitId: { personId: person.id, orgUnitId: unit.id } },
      select: { status: true },
    });
    if (!membership || membership.status !== 'active') {
      throw new BadRequestException({
        code: 'assignee_not_in_class',
        message: '指派对象不是该班级的在册成员',
      });
    }
  }

  private async audit(
    ctx: AuthContext,
    action: string,
    targetId: string,
    after: Record<string, unknown>,
    before?: Record<string, unknown> | null,
  ): Promise<void> {
    const data: Prisma.AuditLogCreateInput = {
      actorSno: ctx.user.sno,
      action,
      targetType: 'todo',
      targetId,
      after: asJson(after),
    };
    if (before) data.before = asJson(before);
    await this.prisma.auditLog.create({ data });
  }
}

const asJson = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;
