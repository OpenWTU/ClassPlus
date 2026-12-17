import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Ctx, RequireRole } from '../../common/auth.decorators';
import { ZodPipe } from '../../common/zod.pipe';
import type { AuthContext } from '@classplus/shared';
import { ArchiveService } from './archive.service';
import { archiveQuerySchema, archiveRunSchema, type ArchiveQuery, type ArchiveRunInput } from './archive.dto';

/**
 * 归档运维接口（班委可用）。
 *
 * 定时任务每天 03:00 自动跑；这里给的是「看归档状态」和「手动补跑」——
 * 比如那天服务挂了、或者活动结束后又补录了签到，需要重新导一份。
 */
@Controller('archive')
export class ArchiveController {
  constructor(private readonly archive: ArchiveService) {}

  /** GET /archive/status —— 最近归档了哪些、还有哪些没归档 */
  @Get('status')
  @RequireRole('class_officer')
  status(@Query(new ZodPipe(archiveQuerySchema)) q: ArchiveQuery, @Ctx() ctx: AuthContext) {
    return this.archive.status(q.classCode ?? ctx.workspaces[0]?.code ?? '', q.days ?? 7, ctx);
  }

  /** POST /archive/run —— 手动补跑某一天 */
  @Post('run')
  @RequireRole('class_officer')
  run(@Body(new ZodPipe(archiveRunSchema)) body: ArchiveRunInput, @Ctx() ctx: AuthContext) {
    return this.archive.runManual(body, ctx);
  }
}
