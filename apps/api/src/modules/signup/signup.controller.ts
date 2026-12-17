import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import type { AuthContext, CreateGroupInput } from '@classplus/shared';
import { createGroupSchema } from '@classplus/shared';
import { Ctx, RequireRole } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import { bigId } from '../../common/access';
import { mineQuerySchema, registerBodySchema, reviewSchema, updateGroupSchema } from './dto';
import type { MineQuery, RegisterBody, ReviewInput, UpdateGroupInput } from './dto';
import { SignupService } from './signup.service';

/**
 * 报名域路由（契约 §4）。
 *
 * 路径都挂在 @Controller() 根上，因为契约把它们分散在 /activities /groups /registrations /signup
 * 四个前缀下，用一个 controller 表达比拆四个更清楚。
 */
@Controller()
export class SignupController {
  constructor(private readonly signup: SignupService) {}

  // ---------------------------------------------------------------- 组别

  @Get('activities/:id/groups')
  listGroups(@Param('id') id: string, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.signup.listGroups(bigId(id, 'activityId'), ctx);
  }

  /**
   * GET /activities/:id/roster —— 录取 / 候补名单榜。
   *
   * 不加 `@RequireRole`：登入且属于本班即可看，权限判定在 service 里
   * （要用活动自己的 classCode 才判得准，见 access.ts 的说明）。
   */
  @Get('activities/:id/roster')
  roster(@Param('id') id: string, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.signup.roster(bigId(id, 'activityId'), ctx);
  }

  @Post('activities/:id/groups')
  @RequireRole('class_officer')
  createGroup(
    @Param('id') id: string,
    @Body(new ZodPipe(createGroupSchema)) body: CreateGroupInput,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.signup.createGroup(bigId(id, 'activityId'), body, ctx);
  }

  @Patch('groups/:gid')
  @RequireRole('class_officer')
  updateGroup(
    @Param('gid') gid: string,
    @Body(new ZodPipe(updateGroupSchema)) body: UpdateGroupInput,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.signup.updateGroup(bigId(gid, 'groupId'), body, ctx);
  }

  @Delete('groups/:gid')
  @RequireRole('class_officer')
  deleteGroup(@Param('gid') gid: string, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.signup.deleteGroup(bigId(gid, 'groupId'), ctx);
  }

  // ---------------------------------------------------------------- 报名

  @Get('groups/:gid/registrations')
  @RequireRole('class_officer')
  listRegistrations(@Param('gid') gid: string, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.signup.listRegistrations(bigId(gid, 'groupId'), ctx);
  }

  @Post('groups/:gid/register')
  register(
    @Param('gid') gid: string,
    @Body(new ZodPipe(registerBodySchema)) body: RegisterBody,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.signup.register(bigId(gid, 'groupId'), body, ctx);
  }

  @Delete('registrations/:id')
  cancel(@Param('id') id: string, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.signup.cancel(bigId(id, 'registrationId'), ctx);
  }

  @Post('registrations/:id/review')
  @RequireRole('class_officer')
  review(
    @Param('id') id: string,
    @Body(new ZodPipe(reviewSchema)) body: ReviewInput,
    @Ctx() ctx: AuthContext,
  ): Promise<unknown> {
    return this.signup.review(bigId(id, 'registrationId'), body, ctx);
  }

  @Get('signup/mine')
  mine(@Query(new ZodPipe(mineQuerySchema)) q: MineQuery, @Ctx() ctx: AuthContext): Promise<unknown> {
    return this.signup.mine(ctx, q);
  }
}
