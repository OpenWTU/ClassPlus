import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AuthContext } from '@classplus/shared';

export const IS_PUBLIC = 'isPublic';
/** 标记接口无需登录 */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const REQUIRED_ROLE = 'requiredRole';
/** 要求当前工作区内角色不低于某等级 */
export const RequireRole = (role: string) => SetMetadata(REQUIRED_ROLE, role);

export const Ctx = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  return ctx.switchToHttp().getRequest().auth as AuthContext;
});

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().auth?.user,
);
