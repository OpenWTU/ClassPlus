import { ConflictException, ForbiddenException, Injectable, Logger, Optional } from '@nestjs/common';
import { DistributedLockService } from '../../common/distributed-lock';
import { roleRank } from '@classplus/shared';
import { accessRank } from '../file/file.policy';
import { withFilePathLocks } from '../file/file-lock';
import { Cron } from '@nestjs/schedule';
import type { AuthContext } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { QUERY_LIMITS } from '../../common/query-limits';
import { CheckinService } from '../checkin/checkin.service';
import { StorageService } from '../file/storage.service';
import { TimetableService } from '../timetable/timetable.service';
import { weekOfDate } from '../timetable/timetable.week';

/**
 * 签到数据每日归档。
 *
 * 每天凌晨把**前一天结束**的签到活动导出成 Excel，落到
 * `班务/考勤/<上课考勤|自习考勤>/第 N 周/<活动名>_全量_<时间戳>_<活动id>.xlsx`。
 *
 * 目录与命名沿用旧站已有结构（考勤/上课考勤/第十二周/近代史 11_27_全量_20261130-122334.xlsx），
 * 这样新旧数据在同一个树里，班委不用学两套；新文件在时间戳后追加活动 id，
 * 避免同一秒归档的两个同名活动写到同一个路径。
 *
 * 为什么放在 API 进程里跑而不是独立脚本：导出逻辑（表头、状态映射、风控列）
 * 全在 CheckinService 里，独立脚本要么复制一份、要么走 HTTP 回调，都不划算。
 */
@Injectable()
export class ArchiveService {
  private readonly log = new Logger('ArchiveService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly checkins: CheckinService,
    private readonly timetable: TimetableService,
    @Optional() private readonly locks?: DistributedLockService,
  ) {}

  /** 每天 03:00（东八区）整理前一天的签到 */
  @Cron('0 3 * * *', { timeZone: 'Asia/Shanghai', name: 'checkin-daily-archive' })
  async daily(): Promise<void> {
    const run = async () => {
      const { start, end } = this.yesterdayRange();
      try {
        const result = await this.archiveRange(start, end);
        if (result.archived > 0 || result.failed > 0) {
          this.log.log(
            `归档完成 ${this.fmt(start)}：成功 ${result.archived}，失败 ${result.failed}，跳过 ${result.skipped}`,
          );
        }
      } catch (err) {
        this.log.error(`归档失败 ${this.fmt(start)}: ${(err as Error).message}`);
      }
    };
    if (this.locks) {
      await this.locks.runExclusive('cron:checkin-daily-archive', 1_800_000, run);
    } else {
      await run();
    }
  }

  /**
   * 归档某个时间区间内结束的活动（手动补跑也走这里）。
   *
   * `skipExisting` 为 true 时，同名文件已存在就不重复导出 —— 定时任务用 true，
   * 手动补跑用 false（班委补跑通常是因为上次数据不全，需要覆盖）。
   */
  async archiveRange(
    start: Date,
    end: Date,
    opts: { classCode?: string; skipExisting?: boolean } = {},
  ): Promise<{ archived: number; skipped: number; failed: number; items: string[] }> {
    /**
     * 上界取 `min(区间末, 现在)`。
     *
     * 还没结束的活动不能归档 —— 签到还在进行，导出来是半截数据。
     * （原来写成两个 `endAt` 键靠对象展开互相覆盖，行为一样但极易改错。）
     */
    const upperBound = new Date(Math.min(end.getTime(), Date.now()));

    const activities = await this.prisma.activity.findMany({
      take: QUERY_LIMITS.MAX_ACTIVITIES,
      where: {
        ...(opts.classCode ? { classCode: opts.classCode } : {}),
        endAt: { gte: start, lt: upperBound },
        checkinEnabled: true,
        status: { notIn: ['cancelled', 'archived'] },
      },
      orderBy: { startAt: 'asc' },
    });

    let archived = 0;
    let skipped = 0;
    let failed = 0;
    const items: string[] = [];

    for (const activity of activities) {
      try {
        const outcome = await this.archiveOne(activity.id, activity.classCode, opts.skipExisting ?? true);
        if (outcome === 'archived') {
          archived += 1;
          items.push(outcome);
        } else {
          skipped += 1;
        }
      } catch (err) {
        failed += 1;
        this.log.warn(`活动 ${activity.id}「${activity.title}」归档失败: ${(err as Error).message}`);
      }
    }
    return { archived, skipped, failed, items };
  }

  /**
   * 班级归属校验（纵深防御）。
   *
   * 守卫已经按请求里的 classCode 判角色了，但那是一道全局闸门；
   * 归档会往目标班的 `班务/考勤` **写文件**，这里再核一次，
   * 与 `ActivityService.assertOfficer` / `score/access.requireRank` 同一口径。
   */
  private assertOfficer(classCode: string, ctx: AuthContext): void {
    const rank = accessRank(ctx, classCode);
    if (rank < roleRank('class_officer')) {
      throw new ForbiddenException({
        code: 'not_class_officer',
        message: '只有本班班委及以上可以使用归档',
      });
    }
  }

  /** GET /archive/status —— 最近 N 天里哪些活动已归档、哪些还没有 */
  async status(classCode: string, days: number, ctx: AuthContext) {
    this.assertOfficer(classCode, ctx);
    const now = new Date();
    const from = new Date(now.getTime() - days * 24 * 3600_000);
    const activities = await this.prisma.activity.findMany({
      where: {
        classCode,
        endAt: { gte: from, lt: now },
        checkinEnabled: true,
        status: { notIn: ['cancelled', 'archived'] },
      },
      orderBy: { endAt: 'desc' },
      select: { id: true, title: true, type: true, startAt: true, endAt: true },
      take: 200,
    });

    /**
     * 与 `archiveOne` 用同一份幂等标记判断，别再按文件名前缀猜 ——
     * 两边口径不一致时会出现「归档了但状态页说没有」。
     */
    const markers = await this.prisma.appMeta.findMany({
      take: QUERY_LIMITS.MAX_ARCHIVE_ITEMS,
      where: { key: { in: activities.map((a) => this.markerKey(a.id)) } },
      select: { key: true, value: true },
    });
    const markerPath = new Map<string, string>();
    for (const m of markers) {
      const v = m.value;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const p = (v as Record<string, unknown>).path;
        if (typeof p === 'string' && p) markerPath.set(m.key, p);
      }
    }

    const paths = [...markerPath.values()];
    const files = paths.length
      ? await this.prisma.fileObject.findMany({
          take: QUERY_LIMITS.MAX_ARCHIVE_ITEMS,
          where: {
            classCode,
            space: 'admin',
            deletedAt: null,
            isDir: false,
            // 标记只证明「曾经归档到这里」；同名路径后来被用户重新上传/覆盖后，
            // 文件已不是归档产物，不能继续显示成已归档。
            ownerSno: SYSTEM_SNO,
            path: { in: paths },
          },
          select: { path: true, size: true, updatedAt: true },
        })
      : [];
    const fileOf = new Map(files.map((f) => [f.path, f]));

    const rows = [];
    for (const a of activities) {
      const folder = await this.targetFolder(classCode, a.type, a.startAt);
      const marked = markerPath.get(this.markerKey(a.id)) ?? null;
      const file = marked ? (fileOf.get(marked) ?? null) : null;
      rows.push({
        activityId: String(a.id),
        title: a.title,
        type: a.type,
        endAt: a.endAt,
        folder,
        archived: Boolean(file),
        filePath: file?.path ?? marked,
        fileSize: file ? Number(file.size) : 0,
        archivedAt: file?.updatedAt ?? null,
      });
    }
    return {
      classCode,
      days,
      items: rows,
      summary: {
        total: rows.length,
        archived: rows.filter((r) => r.archived).length,
        pending: rows.filter((r) => !r.archived).length,
      },
    };
  }

  /** POST /archive/run —— 手动补跑 */
  async runManual(body: { classCode?: string; date?: string; skipExisting?: boolean }, ctx: AuthContext) {
    const classCode = body.classCode ?? ctx.workspaces[0]?.code ?? '';
    this.assertOfficer(classCode, ctx);
    const day = body.date ?? this.ymd(new Date(Date.now() - 24 * 3600_000));
    const start = new Date(`${day}T00:00:00+08:00`);
    const end = new Date(start.getTime() + 24 * 3600_000);
    const result = await this.archiveRange(start, end, {
      classCode,
      skipExisting: body.skipExisting ?? false,
    });
    return { classCode, date: day, ...result };
  }

  /** 单个活动归档；返回 'archived' 或 'skipped' */
  private async archiveOne(
    activityId: bigint,
    classCode: string,
    skipExisting: boolean,
  ): Promise<'archived' | 'skipped'> {
    const activity = await this.prisma.activity.findUnique({ where: { id: activityId } });
    if (!activity) return 'skipped';

    // 一条签到记录都没有的活动不必归档（空表没有价值，还会把目录塞满）
    const hasRecords = await this.prisma.checkinRecord.count({ where: { activityId } });
    if (hasRecords === 0) return 'skipped';

    const folder = await this.targetFolder(activity.classCode, activity.type, activity.startAt);
    const stamp = this.stamp(new Date());
    // 时间戳只到秒：同一秒归档的两个同名活动会算出同一个路径并互相覆盖。
    // 活动 id 是持久且唯一的，放进文件名才能保证两份归档不会争用同一个对象键。
    const baseName = `${this.safeName(activity.title)}_全量_${stamp}_${activity.id}.xlsx`;

    /**
     * 幂等按**活动级标记**判，不按文件名前缀。
     *
     * 前缀 dedupe 会在「同一天有两个同名活动」（比如两节都叫「12-03 C语言」）
     * 时把第二个误判成「已归档」直接跳过 —— 那份数据就永久丢了。
     * 标记记在 `platform_app_meta`，key 带 activityId，天然一一对应。
     */
    const markerKey = this.markerKey(activity.id);
    const basePath = `${folder}/${baseName}`;

    // 锁外快速判定：已归档就不必再导出（真正的判定在锁内重做）
    if (skipExisting && (await this.ownArchivePath(activity.id, activity.classCode))) {
      return 'skipped';
    }

    const { buffer } = await this.checkins.exportXlsx(
      String(activity.id),
      this.systemContext(activity.classCode),
    );

    /**
     * 手动补跑（skipExisting=false）覆盖上一次仍有效的归档文件。
     * 文件名带当前时间戳，每次都拼新路径的话旧表只会越堆越多，
     * 与「补跑是为了覆盖上次不完整的数据」的语义相反；
     * 但旧归档已被删除、被用户同名文件取代时不得复用旧路径去覆盖别人的文件。
     *
     * 这里只是「进锁前的猜测」：真正决定复用/新路径/跳过，以及「目标路径是否
     * 仍归归档所有」的校验，都在下面共享路径锁内完成 —— 导出期间用户上传
     * 抢占同一路径的窗口必须由锁内复核兜住（TOCTOU）。
     */
    let relPath =
      !skipExisting
        ? ((await this.ownArchivePath(activity.id, activity.classCode)) ?? basePath)
        : basePath;

    for (let attempt = 0; attempt < ARCHIVE_PATH_ATTEMPTS; attempt++) {
      const outcome = await withFilePathLocks(
        activity.classCode,
        'admin',
        [relPath],
        async (): Promise<
          { kind: 'archived' } | { kind: 'skipped' } | { kind: 'retry'; path: string }
        > => {
          const ownPath = await this.ownArchivePath(activity.id, activity.classCode);

          if (skipExisting) {
            // 等锁期间另一次归档已经写好了：跳过
            if (ownPath) return { kind: 'skipped' };
          } else if (ownPath && ownPath !== relPath) {
            // 等锁期间归档路径被别的补跑换掉了：改用最新归档路径
            return { kind: 'retry', path: ownPath };
          } else if (!ownPath && relPath !== basePath) {
            // 原来决定复用的旧归档在等锁期间被删除/被用户文件取代：不再复用
            return { kind: 'retry', path: basePath };
          }

          const existing = await this.prisma.fileObject.findUnique({
            where: {
              classCode_space_path: {
                classCode: activity.classCode,
                space: 'admin',
                path: relPath,
              },
            },
            select: { isDir: true, ownerSno: true },
          });
          if (existing?.isDir) {
            throw new ConflictException({ code: 'is_directory', message: '归档路径被同名的目录占用' });
          }
          /**
           * 目标路径可能已被用户上传抢占（owner 不是 system）：不得覆盖/复活，
           * 换一个不冲突的新路径重来（`writeFileUnlocked` 里还有同一道兜底）。
           */
          if (existing && existing.ownerSno !== SYSTEM_SNO) {
            return {
              kind: 'retry',
              path: relPath === basePath
                ? await this.nextArchivePath(activity.classCode, folder, baseName)
                : basePath,
            };
          }

          // name 用文件名本身（path 的最后一段），和旧站已有文件保持一致 ——
          // exportXlsx 返回的 `xxx-签到明细-时间.xlsx` 只适合下载时当附件名
          const fileName = relPath.slice(relPath.lastIndexOf('/') + 1);
          await this.writeFileUnlocked(activity.classCode, relPath, buffer, fileName);
          // 标记与文件写入放在同一个临界区：并发补跑/状态读取不会看到「文件已换、标记还指旧路径」
          await this.prisma.appMeta.upsert({
            where: { key: markerKey },
            create: { key: markerKey, value: { path: relPath, at: new Date().toISOString() } },
            update: { value: { path: relPath, at: new Date().toISOString() } },
          });
          return { kind: 'archived' };
        },
        { db: this.prisma },
      );
      if (outcome.kind === 'retry') {
        relPath = outcome.path;
        continue;
      }
      return outcome.kind;
    }
    throw new ConflictException({
      code: 'archive_path_conflict',
      message: '归档路径持续被其他写入占用，请稍后重试',
    });
  }

  /** 标记指向的路径若仍是「活着的、归档自己写的普通文件」，返回该路径；否则 null */
  private async ownArchivePath(activityId: bigint, classCode: string): Promise<string | null> {
    const marker = await this.prisma.appMeta.findUnique({
      where: { key: this.markerKey(activityId) },
      select: { value: true },
    });
    const archivedPath =
      marker && typeof marker.value === 'object' && marker.value !== null && !Array.isArray(marker.value)
        ? (marker.value as Record<string, unknown>).path
        : null;
    const previousPath = typeof archivedPath === 'string' && archivedPath ? archivedPath : null;
    if (!previousPath) return null;

    // 标记还在，但文件被班委删了（或同名路径已被用户重新上传）→ 不再算归档产物
    const still = await this.prisma.fileObject.findUnique({
      where: {
        classCode_space_path: { classCode, space: 'admin', path: previousPath },
      },
      select: { deletedAt: true, isDir: true, ownerSno: true },
    });
    const own = Boolean(
      still && !still.deletedAt && !still.isDir && still.ownerSno === SYSTEM_SNO,
    );
    return own ? previousPath : null;
  }

  /** 新归档路径被用户文件占用时，按 `_2`、`_3`… 生成不冲突的新路径 */
  private async nextArchivePath(classCode: string, folder: string, baseName: string): Promise<string> {
    const dot = baseName.lastIndexOf('.');
    const stem = dot > 0 ? baseName.slice(0, dot) : baseName;
    const ext = dot > 0 ? baseName.slice(dot) : '';
    for (let n = 2; n <= 50; n++) {
      const candidate = `${folder}/${stem}_${n}${ext}`;
      const row = await this.prisma.fileObject.findUnique({
        where: { classCode_space_path: { classCode, space: 'admin', path: candidate } },
        select: { isDir: true, ownerSno: true },
      });
      if (!row || (!row.isDir && row.ownerSno === SYSTEM_SNO)) return candidate;
    }
    return `${folder}/${stem}_${Date.now().toString(36)}${ext}`;
  }

  /**
   * 归档目录：考勤/<上课考勤|自习考勤>/第 N 周。
   *
   * 分类**只看活动 type**：selfstudy → 自习考勤，其余 → 上课考勤。
   * 不要按标题猜 —— 「晚自习」虽然带「自习」两个字，但它是上课类型，
   * 归到上课考勤才对（2026-12-06 确认）。
   */
  private async targetFolder(classCode: string, type: string, startAt: Date): Promise<string> {
    const category = type === 'selfstudy' ? '自习考勤' : '上课考勤';
    /**
     * 学期起点直接用 `TimetableService.getTermStart`，不要自己再解析一遍。
     *
     * 它已经做了 JSON 兼容 + `isValidISODate` 校验；自己解析的话，
     * `appMeta` 里存了 `{"startDate":"2026-09-01T00:00:00.000Z"}` 这类历史脏值
     * 会让 `weekOfDate` → `dateToDb` 抛异常，被外层 per-activity catch 吞成 failed
     * —— 当天所有活动一个文件都出不来，只留一条 warn。
     */
    let week: number | null = null;
    try {
      const termStart = await this.timetable.getTermStart(classCode);
      if (termStart) week = weekOfDate(this.ymd(startAt), termStart) ?? null;
    } catch {
      // 学期数据异常 → 退化成无周目录，不影响归档本身
      week = null;
    }
    // 没配学期时用固定目录名，别让「考勤/上课考勤」下直接堆文件 ——
    // 日后补配学期会换层级，判重前缀跟着变，容易在同一批活动上重复归档
    return week ? `考勤/${category}/第${this.cnNum(week)}周` : `考勤/${category}/未分周`;
  }

  /**
   * 直接写对象存储 + file_object/file_version，不走 HTTP 分片流程。
   * 调用方必须已经持有共享路径锁（`withFilePathLocks(classCode, 'admin', [relPath])`）。
   */
  private async writeFileUnlocked(
    classCode: string,
    relPath: string,
    body: Buffer,
    name: string,
  ): Promise<void> {
    const sha = await this.sha256(body);
    const liveKey = this.storage.objectKey(classCode, 'admin', relPath);
    const dir = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '';

    const existing = await this.prisma.fileObject.findUnique({
      where: { classCode_space_path: { classCode, space: 'admin', path: relPath } },
    });
    if (existing && existing.isDir) {
      throw new ConflictException({ code: 'is_directory', message: '归档路径被同名的目录占用' });
    }
    /**
     * 只允许覆盖归档自己的产物（owner=system）。用户同名文件（含已被软删的占位行）
     * 不能被归档补跑替换/复活。调用方已在锁内判过一次，这里是同一临界区内的兜底。
     */
    if (existing && existing.ownerSno !== SYSTEM_SNO) {
      throw new ConflictException({
        code: 'archive_path_occupied',
        message: '归档路径已被其他文件占用',
      });
    }

    // 父目录补目录记录，否则前端目录树看不到这一层；先于写对象执行，
    // 上级被普通文件占用时直接失败，不覆盖、也不留下新对象
    if (dir) await this.ensureDirs(classCode, dir);

    const historyKey =
      existing && existing.currentVer > 0
        ? this.storage.versionKey(classCode, 'admin', relPath, existing.currentVer)
        : null;
    const historyCopied = historyKey ? await this.storage.copyQuiet(liveKey, historyKey) : false;
    const previousWopanPath = existing?.storageKind === 'wopan' ? existing.wopanPath : null;
    await this.storage.putBuffer(liveKey, body, XLSX_MIME);

    try {
      await this.prisma.$transaction(async (tx) => {
      const row = await tx.fileObject.upsert({
        where: { classCode_space_path: { classCode, space: 'admin', path: relPath } },
        create: {
          classCode,
          space: 'admin',
          path: relPath,
          name,
          isDir: false,
          size: BigInt(body.length),
          mime: XLSX_MIME,
          sha256: sha,
          ownerSno: SYSTEM_SNO,
          currentVer: 1,
        },
        update: {
          name,
          isDir: false,
          size: BigInt(body.length),
          mime: XLSX_MIME,
          sha256: sha,
          ownerSno: SYSTEM_SNO,
          currentVer: { increment: 1 },
          // 同路径曾被软删时重新激活，否则写进对象存储但列表看不到
          deletedAt: null,
          // 新内容已落到本地对象，不能继续沿用旧的云盘副本指针
          storageKind: 'local',
          wopanPath: null,
        },
      });
      // 旧内容已复制到不可变版本键，旧版本行不能再指向即将被覆盖的 live 键
      if (existing && existing.currentVer > 0) {
        await tx.fileVersion.updateMany({
          where: { fileId: existing.id, version: existing.currentVer },
          data: {
            ...(historyCopied && historyKey ? { objectKey: historyKey } : {}),
            wopanPath: previousWopanPath,
          },
        });
      }
      await tx.fileVersion.create({
        data: {
          fileId: row.id,
          version: row.currentVer,
          size: BigInt(body.length),
          sha256: sha,
          objectKey: liveKey,
          createdBy: SYSTEM_SNO,
        },
      });
      });
    } catch (e) {
      /**
       * 事务已回滚：数据库仍指向旧内容，可 live 键已被新内容覆盖。
       * 用覆盖前复制出的不可变历史对象写回 live，避免「元数据/版本是旧的、内容却是新的」。
       * 没有历史副本（原本无对象/复制失败）时无法恢复，只清理「原本没有行」的孤儿对象。
       */
      try {
        if (historyCopied && historyKey) {
          const restored = await this.storage.copyQuiet(historyKey, liveKey);
          if (!restored) {
            this.log.error(`归档落库失败后无法恢复 live 对象：${classCode}/admin/${relPath}`);
          }
        } else if (!existing) {
          const row = await this.prisma.fileObject.findUnique({
            where: { classCode_space_path: { classCode, space: 'admin', path: relPath } },
            select: { id: true },
          });
          if (!row) await this.storage.removeQuiet(liveKey);
        }
      } catch {
        /* 补偿失败不覆盖原始错误；对象存储错误已由各自 *Quiet 记录 */
      }
      throw e;
    }
  }

  private async ensureDirs(classCode: string, dir: string): Promise<void> {
    const segs = dir.split('/').filter(Boolean);
    let acc = '';
    for (const seg of segs) {
      acc = acc ? `${acc}/${seg}` : seg;
      const found = await this.prisma.fileObject.findUnique({
        where: { classCode_space_path: { classCode, space: 'admin', path: acc } },
        select: { isDir: true },
      });
      if (found && !found.isDir) {
        throw new ConflictException({ code: 'not_a_directory', message: `路径 ${acc} 已被同名文件占用` });
      }
      const row = await this.prisma.fileObject.upsert({
        where: { classCode_space_path: { classCode, space: 'admin', path: acc } },
        create: {
          classCode,
          space: 'admin',
          path: acc,
          name: seg,
          isDir: true,
          size: 0n,
          ownerSno: SYSTEM_SNO,
        },
        /**
         * 与 `FileService.mkdir` 对齐，清掉 `deletedAt`。
         *
         * 少了这一步：班长把 `考勤` 删了（软删整棵子树）→ 次日 03:00 归档写入新文件
         * （文件行是活的）→ 目录行还是删除态 → 但 `list()` 会按路径前缀合成缺失的目录
         * → 用户看到「我删掉的文件夹自己长回来了，里面只有几份归档表」。
         */
        update: { deletedAt: null },
        select: { isDir: true },
      });
      // 预检后仍可能被并发创建成普通文件：这时不能再把它当目录用
      if (!row.isDir) {
        throw new ConflictException({ code: 'not_a_directory', message: `路径 ${acc} 已被同名文件占用` });
      }
    }
  }

  /**
   * 归档用的系统上下文。
   *
   * 导出接口本身要 `assertOfficer`，这里构造一个「本班班长」的上下文让它通过 ——
   * 定时任务没有登录用户，但不能为此在导出逻辑里开一个 `if (system) skipAuth` 的后门，
   * 那种口子迟早被别处误用。
   */
  private systemContext(classCode: string): AuthContext {
    return {
      user: { id: '0', sno: SYSTEM_SNO, name: '系统', status: 'active', mustChangePassword: false },
      workspaces: [
        {
          slug: classCode,
          code: classCode,
          name: classCode,
          role: 'class_admin',
          duty: null,
          canManage: true,
          canOfficer: true,
        },
      ],
      platform: false,
      grants: [],
    };
  }

  /** `platform_app_meta` 里记录「这个活动归档到哪个文件」 */
  private markerKey(activityId: bigint): string {
    return `archive:activity:${activityId}`;
  }

  private yesterdayRange(): { start: Date; end: Date } {
    const now = new Date(Date.now() + 8 * 3600_000);
    const y = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
    const start = new Date(y.getTime() - 8 * 3600_000);
    return { start, end: new Date(start.getTime() + 24 * 3600_000) };
  }

  private ymd(d: Date): string {
    const t = new Date(d.getTime() + 8 * 3600_000);
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
  }

  private stamp(d: Date): string {
    const t = new Date(d.getTime() + 8 * 3600_000);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}-${p(t.getUTCHours())}${p(t.getUTCMinutes())}${p(t.getUTCSeconds())}`;
  }

  private fmt(d: Date): string {
    return this.ymd(d);
  }

  /**
   * 文件名清理。
   *
   * 对齐已有文件的风格：「近代史 11_27_全量_…」「周日自习 11_29 上午_全量_…」——
   * **空格保留**，只把斜杠等非法字符换成下划线。把空格也压成下划线会和旧数据对不上。
   */
  private safeName(title: string): string {
    // 逻辑路径统一拒绝控制字符；若原样写进文件名，列表看得见却永远下载不了
    return title.replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, '_').trim().slice(0, 120) || '未命名';
  }

  /**
   * 周次转中文数字，**全区间统一**。
   *
   * 原来 `n < 20` 之后直接返回阿拉伯数字，于是 1–19 是「第十二周」、20 起是
   * 「第20周」—— 和旧站「第十二周」的风格在 20 周后断裂，目录排序也会错乱。
   */
  private cnNum(n: number): string {
    const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
    if (n <= 0) return String(n);
    if (n < 10) return digits[n];
    if (n === 10) return '十';
    if (n < 20) return `十${digits[n - 10]}`;
    if (n < 100) {
      const tens = Math.floor(n / 10);
      const ones = n % 10;
      return `${digits[tens]}十${ones ? digits[ones] : ''}`;
    }
    return String(n);
  }

  private async sha256(body: Buffer): Promise<string> {
    const { createHash } = await import('node:crypto');
    return createHash('sha256').update(body).digest('hex');
  }
}

/** 归档路径被并发占用时最多重试几次（每次换路径重新加锁） */
const ARCHIVE_PATH_ATTEMPTS = 5;
const SYSTEM_SNO = 'system';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
