/**
 * identity 域 HTTP 入口。
 *
 * 路由前缀：`@Controller('identity')` + 全局 `/api` → `/api/identity/...`
 * 权限：读接口登录即可（可见范围在服务层按工作区收窄）；写接口 `@RequireRole('class_admin')`，
 *       服务层另有「本班班长」二次校验。
 */
import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthContext } from '@classplus/shared';
import { Ctx, RequireRole } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import {
  auditQuerySchema,
  createPersonSchema,
  personListQuerySchema,
  snoParamSchema,
  statsQuerySchema,
  updatePersonSchema,
} from './identity.dto';
import type {
  AuditQuery,
  CreatePersonInput,
  PersonListQuery,
  StatsQuery,
  UpdatePersonInput,
} from './identity.dto';
import { IdentityService } from './identity.service';

@Controller('identity')
export class IdentityController {
  constructor(private readonly identity: IdentityService) {}

  // ---- 花名册 -------------------------------------------------------------

  @Get('persons')
  listPersons(
    @Ctx() ctx: AuthContext,
    @Query(new ZodPipe(personListQuerySchema)) query: PersonListQuery,
  ) {
    return this.identity.listPersons(ctx, query);
  }

  @Get('persons/:sno')
  getPerson(
    @Ctx() ctx: AuthContext,
    @Param('sno', new ZodPipe(snoParamSchema)) sno: string,
  ) {
    return this.identity.getPerson(ctx, sno);
  }

  @Post('persons')
  @RequireRole('class_admin')
  createPerson(
    @Ctx() ctx: AuthContext,
    @Body(new ZodPipe(createPersonSchema)) body: CreatePersonInput,
    @Req() req: Request,
  ) {
    return this.identity.createPerson(ctx, body, clientIp(req));
  }

  @Patch('persons/:sno')
  @RequireRole('class_admin')
  updatePerson(
    @Ctx() ctx: AuthContext,
    @Param('sno', new ZodPipe(snoParamSchema)) sno: string,
    @Body(new ZodPipe(updatePersonSchema)) body: UpdatePersonInput,
    @Req() req: Request,
  ) {
    // 班内角色/职务的落点允许走 ?classCode=（守卫也是从这里取 slug）
    const fromQuery = typeof req.query?.classCode === 'string' ? req.query.classCode : undefined;
    const patch: UpdatePersonInput = fromQuery && !body.classCode ? { ...body, classCode: fromQuery } : body;
    return this.identity.updatePerson(ctx, sno, patch, clientIp(req));
  }

  // ---- 班级 / 组织 --------------------------------------------------------

  @Get('classes')
  listClasses(@Ctx() ctx: AuthContext) {
    return this.identity.listClasses(ctx);
  }

  @Get('org-units')
  orgUnits(@Ctx() ctx: AuthContext) {
    return this.identity.orgTree(ctx);
  }

  // ---- 审计 / 统计 --------------------------------------------------------

  @Get('audit')
  @RequireRole('class_admin')
  listAudit(
    @Ctx() ctx: AuthContext,
    @Query(new ZodPipe(auditQuerySchema)) query: AuditQuery,
  ) {
    return this.identity.listAudit(ctx, query);
  }

  @Get('stats')
  stats(@Ctx() ctx: AuthContext, @Query(new ZodPipe(statsQuerySchema)) query: StatsQuery) {
    return this.identity.stats(ctx, query);
  }
}

function clientIp(req: Request): string | undefined {
  // main.ts 配置了 trust proxy=loopback：req.ip 取的是 nginx 追加的真实来源，
  // 而不是客户端可伪造的 X-Forwarded-For 第一段。
  return req.ip || undefined;
}
