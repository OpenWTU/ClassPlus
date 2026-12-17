import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { AuthContext } from '@classplus/shared';
import { roleRank } from '@classplus/shared';

/**
 * **班级范围判权的唯一实现。**
 *
 * ## 为什么必须只有一份
 *
 * 全局守卫（`JwtAuthGuard` + `@RequireRole`）只能判"任意工作区里的最高角色"，
 * 因为 `/groups/:gid`、`/activities/:id/groups` 这类路径在 params 里只有 id，
 * 守卫根本拿不到 classCode。后果是：A 班班委能改到 B 班的数据。
 *
 * 所以规定：**凡"先按 id 找到活动/组别，再判权限"的接口，必须在 service 层
 * 用资源自己的 classCode 再判一次**。这条规则原来在 score / signup / todo / notice
 * 四个模块各抄了一遍（`access.ts` × 4），语义已经开始漂：
 *
 *   · `roleIn` 有的按 `w.code` 匹配，有的按 `slug || code`
 *   · `resolveClassCode` 报的 code 有的是 `not_in_class`，有的是 `forbidden_class`
 *   · `visibleClassCodes` 与 `scopeForRead` 是同一件事的两个名字
 *
 * 现在全部收进这里，模块只 import 不实现。**新增模块请直接复用，不要再抄一份。**
 *
 * ## 角色等级
 *
 * 用 `roleRank()`：`class_admin`=3、`class_officer`=2、`student`=1。
 * 平台管理员（`ctx.platform`）一律视为 6（高于任何班级角色），但只在
 * "判权"上等同，**不改变落点班级** —— 落点仍由 `resolveClassCode` 决定。
 */

/** 平台管理员在班级维度上的等级 */
const PLATFORM_RANK = 6;

/** 解析路径/查询里的数字 id（BigInt 精确，不经 Number） */
export function bigId(raw: string | undefined, field = 'id', code = 'bad_id'): bigint {
  const text = (raw ?? '').trim();
  if (!/^\d{1,19}$/.test(text)) {
    throw new BadRequestException({ code, message: `${field} 不合法` });
  }
  const id = BigInt(text);
  // 19 位仍可能超过 PostgreSQL BIGINT 上限；越界交给 Prisma 会变成 500，这里按非法 id 返回 400
  if (id > 9223372036854775807n) {
    throw new BadRequestException({ code, message: `${field} 不合法` });
  }
  // 数据库自增 id 从 1 开始；0 只可能查空并最终变成业务 404，提前按非法 id 拒绝
  if (id <= 0n) {
    throw new BadRequestException({ code, message: `${field} 不合法` });
  }
  return id;
}

/** 当前用户在某班级工作区的外部角色；不在该工作区返回 null */
export function roleIn(ctx: AuthContext, classCode: string): string | null {
  const ws = ctx.workspaces.find((w) => w.slug === classCode || w.code === classCode);
  return ws ? ws.role : null;
}

/**
 * 当前用户在某班的角色等级：平台权限 6，否则取该班工作区角色。
 * 不在该班 → 0（低于一切角色，等价于"无权"）。
 */
export function rankInClass(ctx: AuthContext, classCode: string): number {
  if (ctx.platform) return PLATFORM_RANK;
  const role = roleIn(ctx, classCode);
  return role ? roleRank(role) : 0;
}

/** 要求至少具备 need 角色（`class_officer`=2 / `class_admin`=3） */
export function requireRank(
  ctx: AuthContext,
  classCode: string,
  need: 'class_officer' | 'class_admin',
): void {
  if (rankInClass(ctx, classCode) < roleRank(need)) {
    throw new ForbiddenException({ code: 'insufficient_role', message: '权限不足' });
  }
}

export function canOfficer(ctx: AuthContext, classCode: string): boolean {
  return rankInClass(ctx, classCode) >= roleRank('class_officer');
}

/** 写操作：班委及以上 */
export function assertOfficer(classCode: string, ctx: AuthContext): void {
  if (canOfficer(ctx, classCode)) return;
  throw new ForbiddenException({
    code: 'insufficient_role',
    message: '需要该班级的班委及以上权限',
  });
}

/** 管理操作：班长及以上（平台管理员放行） */
export function assertAdmin(classCode: string, ctx: AuthContext): void {
  if (ctx.platform) return;
  const role = roleIn(ctx, classCode);
  if (role && roleRank(role) >= roleRank('class_admin')) return;
  throw new ForbiddenException({
    code: 'insufficient_role',
    message: '需要该班级的班长权限',
  });
}

/** 读操作：必须是该班工作区成员（平台管理员放行） */
export function assertMember(classCode: string, ctx: AuthContext): void {
  if (ctx.platform) return;
  if (roleIn(ctx, classCode)) return;
  throw new ForbiddenException({
    code: 'forbidden_class',
    message: '你不在该班级工作区，无权访问',
  });
}

/**
 * 写接口的落点班级：显式 classCode 必须是自己的班；缺省取第一个工作区。
 *
 * 这条规则同时兜住"跨班写入"：传别人班的 code 会在 `assertMember` 直接 403。
 */
export function resolveClassCode(ctx: AuthContext, raw?: string): string {
  const classCode = (raw ?? '').trim();
  if (classCode) {
    assertMember(classCode, ctx);
    return classCode;
  }
  const first = ctx.workspaces[0];
  if (!first) {
    throw new BadRequestException({ code: 'class_required', message: '缺少 classCode' });
  }
  return first.code;
}

/**
 * 读接口的班级范围：
 * - 显式 classCode → `[classCode]`（必须是自己所在班）
 * - 平台管理员且未指定 → `null`（不限制）
 * - 其余 → 本人全部工作区 code（去重，可能为空数组）
 */
export function scopeForRead(ctx: AuthContext, raw?: string): string[] | null {
  const classCode = (raw ?? '').trim();
  if (classCode) {
    assertMember(classCode, ctx);
    return [classCode];
  }
  if (ctx.platform) return null;
  return [...new Set(ctx.workspaces.map((w) => w.code))];
}

/** `scopeForRead` 的严格版：拿不到任何班级就 400，用于必须落在一个班上的接口 */
export function visibleClassCodes(ctx: AuthContext, raw?: string): string[] | null {
  const codes = scopeForRead(ctx, raw);
  if (codes !== null && codes.length === 0) {
    throw new BadRequestException({ code: 'class_required', message: '缺少 classCode' });
  }
  return codes;
}

/**
 * `scope=all` 的范围：只放开自己当班委（或平台）的班。
 * 避免班委看到别人班的个人待办/私人条目。
 */
export function scopeForAll(ctx: AuthContext, raw?: string): string[] | null {
  const classCode = (raw ?? '').trim();
  if (classCode) {
    assertMember(classCode, ctx);
    assertOfficer(classCode, ctx);
    return [classCode];
  }
  if (ctx.platform) return null;
  const codes = [
    ...new Set(
      ctx.workspaces
        .filter((w) => roleRank(w.role) >= roleRank('class_officer'))
        .map((w) => w.code),
    ),
  ];
  if (codes.length === 0) {
    throw new ForbiddenException({
      code: 'insufficient_role',
      message: '需要班委及以上权限才能查看全部',
    });
  }
  return codes;
}
