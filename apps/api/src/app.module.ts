import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { APP_GUARD } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { InfraModule } from './common/infra.module';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { HealthController } from './health.controller';
import { IdentityModule } from './modules/identity/identity.module';
import { ActivityModule } from './modules/activity/activity.module';
import { CheckinModule } from './modules/checkin/checkin.module';
import { SignupModule } from './modules/signup/signup.module';
import { ScoreModule } from './modules/score/score.module';
import { FileModule } from './modules/file/file.module';
import { NoticeModule } from './modules/notice/notice.module';
import { TodoModule } from './modules/todo/todo.module';
import { TimetableModule } from './modules/timetable/timetable.module';
import { OverviewModule } from './modules/overview/overview.module';
import { ArchiveModule } from './modules/archive/archive.module';
import { DownloadModule } from './modules/download/download.module';
import { AppModule as AppClientModule } from './modules/app/app.module';
import { AppVersionGuard } from './common/app-version.guard';
import { PushModule } from './modules/push/push.module';
import { RealtimeModule } from './modules/realtime/realtime.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    // 签到数据每日归档（ArchiveService 的 @Cron）
    ScheduleModule.forRoot(),
    PrismaModule,
    InfraModule,
    AuthModule,
    IdentityModule,
    ActivityModule,
    CheckinModule,
    SignupModule,
    ScoreModule,
    FileModule,
    NoticeModule,
    TodoModule,
    TimetableModule,
    OverviewModule,
    ArchiveModule,
    // 直链下载票据：动态生成的文件（考勤 Excel 等）换成可被浏览器直接 GET 的短链
    DownloadModule,
    // App 支撑：遥控开关 / 版本清单 / 日志上报
    AppClientModule,
    // 实时推送（WebSocket /ws）：通知发布后立刻告知在线客户端
    PushModule,
    RealtimeModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    /**
     * 版本闸门必须在 JwtAuthGuard **之后**：先认证再判版本。
     * 反过来的话，版本过低的未登录请求会先被 426 拦住，
     * 客户端就没法走到登录页（而登录页恰恰是白名单里的）。
     */
    { provide: APP_GUARD, useClass: AppVersionGuard },
  ],
})
export class AppModule {}
