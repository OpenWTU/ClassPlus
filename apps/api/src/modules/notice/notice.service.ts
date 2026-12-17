import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Notice } from '@classplus/db';
import { Prisma } from '@classplus/db';
import type {
  AuthContext,
  Paged,
  PendingNoticeItem,
  PendingNoticesQuery,
  PendingNoticesResponse,
} from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { ActivityRosterService } from '../activity/roster.service';
import { PushService } from '../push/push.service';
import { RealtimePublisher } from '../realtime/realtime.publisher';
import {
  assertMember,
  assertOfficer,
  bigId,
  canOfficer,
  resolveClassCode,
  scopeForRead,
} from '../../common/access';
import type {
  CreateNoticeInput,
  ListNoticesQuery,
  MarkReadInput,
  UpdateNoticeInput,
} from './notice.dto';
import {
  excerptOf,
  serializeNoticeDetail,
  serializeNoticeListItem,
  type NoticeDetail,
  type NoticeListItem,
} from './notice.mapper';

/**
 * 通知域服务（契约 §7）。
 *
 * 口径：
 * - 列表 = 已发布 + 未软删 + 未过期；置顶优先，再按 publishedAt 倒序。
 * - 详情写 `NoticeRead` 已读回执（upsert 幂等，重复打开不刷新首次已读时间）。
 * - `readCount` 取 `NoticeRead` 行数，`totalMembers` 取该班 active 成员数（口径复用 ActivityRosterService）。
 * - 列表的 `isRead` / 已读数 / 作者姓名 / 班级人数全部批量取，不按行循环查库。
 * - 审计 `targetType='notice'`。
 */

/** 单个请求里 nameMap 的 IN 上限，防御异常入参 */
const NAME_IN_LIMIT = 500;

/** Json 列写入前先过一遍 JSON 往返，保证是纯对象 */
const asJson = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;

export interface NoticeReadsResult {
  noticeId: string;
  title: string;
  totalMembers: number;
  readCount: number;
  unreadCount: number;
  read: { sno: string; name: string; readAt: Date }[];
  unread: { sno: string; name: string }[];
}

@Injectable()
export class NoticeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly roster: ActivityRosterService,
    /** 通知落库后立刻推给在线客户端，让 App 秒级收到（不必等下一轮 60 秒轮询） */
    private readonly realtime: RealtimePublisher,
    /**
     * 系统级推送（S0 底座）。与 `realtime` 的分工：
     *   · `realtime`：App **在前台**时走 WebSocket，秒级，不耗电
     *   · `push`：App **不在前台**时走系统通道，用户能收到横幅
     * 两者都失败还有 60 秒轮询兜底，所以这里是**尽力而为**，绝不阻塞发通知。
     */
    private readonly push: PushService,
  ) {}

  // ---------------------------------------------------------------- 取数

  private async findNoticeOrThrow(rawId: string): Promise<Notice> {
    const id = bigId(rawId, '通知 ID', 'bad_notice_id');
    const notice = await this.prisma.notice.findUnique({ where: { id } });
    if (!notice || notice.deletedAt) {
      throw new NotFoundException({ code: 'notice_not_found', message: '通知不存在' });
    }
    return notice;
  }

  /** 学号 → 姓名（一次 IN 查询，缺人回退学号） */
  private async nameMap(snos: string[]): Promise<Map<string, string>> {
    const uniq = [...new Set(snos.filter((s) => !!s))].slice(0, NAME_IN_LIMIT);
    if (uniq.length === 0) return new Map();
    const rows = await this.prisma.person.findMany({
      where: { sno: { in: uniq } },
      select: { sno: true, name: true },
    });
    return new Map(rows.map((r) => [r.sno, r.name]));
  }

  /**
   * 列表过滤条件：已发布 / 未软删 / 未过期 / 班级范围 / 分类 / 关键字。
   *
   * 参数类型故意收窄成「只读这三项」而不是整个 `ListNoticesQuery`：
   * `pending()` 没有 page/size，硬塞会需要 `as` 断言（等于对类型系统撒谎，
   * 以后有人给它加必填字段就会在运行期炸）。
   */
  private buildListWhere(
    query: Pick<ListNoticesQuery, 'classCode' | 'category' | 'q'>,
    ctx: AuthContext,
    now: Date,
  ): Prisma.NoticeWhereInput {
    const scope = scopeForRead(ctx, query.classCode);
    const where: Prisma.NoticeWhereInput = {
      deletedAt: null,
      status: 'published',
      AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
    };
    if (scope !== null) where.classCode = { in: scope };
    if (query.category) where.category = query.category;
    const q = query.q?.trim();
    if (q) {
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { content: { contains: q, mode: 'insensitive' } },
      ];
    }
    return where;
  }

  // ---------------------------------------------------------------- 列表

  async list(query: ListNoticesQuery, ctx: AuthContext): Promise<Paged<NoticeListItem>> {
    const now = new Date();
    const where = this.buildListWhere(query, ctx, now);
    const skip = (query.page - 1) * query.size;

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.notice.count({ where }),
      this.prisma.notice.findMany({
        where,
        orderBy: [{ pinned: 'desc' }, { publishedAt: 'desc' }, { id: 'desc' }],
        skip,
        take: query.size,
      }),
    ]);

    const ids = rows.map((r) => r.id);

    // 三张表各一次批量查询，页内条数不增加查询次数（无 N+1）
    const [readGroups, myReads, names, members] = await Promise.all([
      ids.length
        ? this.prisma.noticeRead.groupBy({
            by: ['noticeId'],
            where: { noticeId: { in: ids } },
            _count: { _all: true },
          })
        : Promise.resolve([] as { noticeId: bigint; _count: { _all: number } }[]),
      ids.length
        ? this.prisma.noticeRead.findMany({
            where: { personSno: ctx.user.sno, noticeId: { in: ids } },
            select: { noticeId: true },
          })
        : Promise.resolve([] as { noticeId: bigint }[]),
      this.nameMap(rows.map((r) => r.authorSno)),
      this.roster.memberCounts(rows.map((r) => r.classCode)),
    ]);

    const readCountBy = new Map(readGroups.map((g) => [String(g.noticeId), g._count._all]));
    const readIds = new Set(myReads.map((r) => String(r.noticeId)));

    return {
      items: rows.map((row) =>
        serializeNoticeListItem(row, {
          readCount: readCountBy.get(String(row.id)) ?? 0,
          totalMembers: members.get(row.classCode) ?? 0,
          isRead: readIds.has(String(row.id)),
          authorName: names.get(row.authorSno) ?? row.authorSno,
        }),
      ),
      total,
      page: query.page,
      size: query.size,
    };
  }

  // ---------------------------------------------------------------- 详情

  /** 详情：越权/未发布/已删除一律按「不存在」处理，同时幂等写已读回执 */
  async detail(rawId: string, ctx: AuthContext): Promise<NoticeDetail> {
    const notice = await this.findNoticeOrThrow(rawId);
    assertMember(notice.classCode, ctx);
    if (notice.status !== 'published' && !canOfficer(ctx, notice.classCode)) {
      throw new NotFoundException({ code: 'notice_not_found', message: '通知不存在' });
    }

    // 幂等：唯一键 (noticeId, personSno) 上 upsert，已读时间保留首次值
    await this.prisma.noticeRead.upsert({
      where: { noticeId_personSno: { noticeId: notice.id, personSno: ctx.user.sno } },
      create: { noticeId: notice.id, personSno: ctx.user.sno },
      update: {},
    });

    const [readCount, totalMembers, names] = await Promise.all([
      this.prisma.noticeRead.count({ where: { noticeId: notice.id } }),
      this.roster.memberCounts([notice.classCode]).then((m) => m.get(notice.classCode) ?? 0),
      this.nameMap([notice.authorSno]),
    ]);

    return serializeNoticeDetail(notice, {
      readCount,
      totalMembers,
      isRead: true,
      authorName: names.get(notice.authorSno) ?? notice.authorSno,
    });
  }

  // ---------------------------------------------------------------- 创建

  async create(dto: CreateNoticeInput, classCodeRaw: string | undefined, ctx: AuthContext): Promise<NoticeDetail> {
    const classCode = resolveClassCode(ctx, classCodeRaw);
    assertOfficer(classCode, ctx);

    const unit = await this.prisma.orgUnit.findFirst({
      where: { code: classCode, type: 'class' },
      select: { id: true },
    });
    if (!unit) throw new BadRequestException({ code: 'class_not_found', message: '班级不存在' });

    const created = await this.prisma.notice.create({
      data: {
        classCode,
        title: dto.title,
        content: dto.content,
        category: dto.category,
        pinned: dto.pinned,
        status: 'published',
        publishedAt: new Date(),
        expiresAt: dto.expiresAt ?? null,
        attachments: dto.attachments ? asJson(dto.attachments) : undefined,
        authorSno: ctx.user.sno,
      },
    });

    await this.audit(ctx, 'notice.create', String(created.id), {
      classCode,
      title: created.title,
      category: created.category,
      pinned: created.pinned,
      expiresAt: created.expiresAt,
    });

    const totalMembers = (await this.roster.memberCounts([classCode])).get(classCode) ?? 0;
    /* 推送要的是学号列表，与 totalMembers 同源（同一份应到名单） */
    const rosterSnos = (await this.roster.roster(classCode)).map((m) => m.sno);

    /**
     * 实时推送：只带 id/标题/分类，客户端收到后再去 `GET /notices/pending`
     * 拉权威数据。这样"弹什么、游标怎么走"仍然只有 `NoticePoller` 一处逻辑。
     *
     * 放在 `serializeNoticeDetail` 之前调用也行，但放这里更清楚：
     * 数据库已经写成功了，推送是"附加动作"，失败不影响返回。
     */
    this.realtime.noticePublished(classCode, {
      id: created.id,
      title: created.title,
      category: created.category,
    });

    /*
      系统推送（S0 底座）。**fire-and-forget**：

        · 发通知是主流程，推送是旁路 —— 推送服务挂了不能让班委发不出通知
        · 不 await，接口响应时间不受推送影响
        · 失败只记日志；60 秒轮询仍然会把通知送到

      深链只给相对路径 `/notices`，由各端自己翻译成 open_path / URL / 小程序路由 ——
      这是六端统一的契约，服务端不关心壳。
    */
    void this.push
      .notifyMany(
        rosterSnos,
        {
          title: created.title,
          body: created.category ? `【${created.category}】${created.title}` : created.title,
          path: '/notices',
          kind: 'notice',
        },
      )
      .catch(() => undefined);

    return serializeNoticeDetail(created, {
      readCount: 0,
      totalMembers,
      isRead: false,
      authorName: ctx.user.name,
    });
  }

  /**
   * 批量标记已读（"点开通知即已读"的服务端实现）。
   *
   * ## 为什么不复用 `GET /notices/:id`
   *
   * 详情接口的 upsert 是**副作用**，语义上不干净；而且客户端点一条通知时
   * 通常想连带把更早的一起标掉（用户其实已经滚过去了）。
   *
   * ## 权限
   *
   * 只标记**这个人能看到的班**里的通知：`classCode` 会经
   * `resolveClassCode` 归一，再 `assertMember` 校验。跨班越权标不到别人的。
   *
   * ## 幂等
   *
   * `noticeRead` 有 `(noticeId, personSno)` 唯一键，`createMany({skipDuplicates})`
   * 反复调用不会报错、也不会改掉首次已读时间。
   */
  async markRead(dto: MarkReadInput, classCodeRaw: string | undefined, ctx: AuthContext): Promise<{ marked: number }> {
    const classCode = resolveClassCode(ctx, dto.classCode ?? classCodeRaw);
    assertMember(classCode, ctx);

    const upTo = dto.upToId == null ? null : bigId(String(dto.upToId), '通知 ID', 'bad_notice_id');

    const candidates = await this.prisma.notice.findMany({
      where: {
        classCode,
        deletedAt: null,
        status: 'published',
        ...(upTo == null ? {} : { id: { lte: upTo } }),
      },
      select: { id: true },
    });
    if (candidates.length === 0) return { marked: 0 };

    const res = await this.prisma.noticeRead.createMany({
      data: candidates.map((n) => ({ noticeId: n.id, personSno: ctx.user.sno })),
      skipDuplicates: true,
    });
    return { marked: res.count };
  }

  // ---------------------------------------------------------------- 更新

  /** 作者 或 班委；作者身份优先，避免作者降职后改不了自己的通知 */
  async update(rawId: string, dto: UpdateNoticeInput, ctx: AuthContext): Promise<NoticeDetail> {
    const notice = await this.findNoticeOrThrow(rawId);
    assertMember(notice.classCode, ctx);
    this.assertAuthorOrAdmin(notice, ctx);

    const data: Prisma.NoticeUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.content !== undefined) data.content = dto.content;
    if (dto.category !== undefined) data.category = dto.category;
    if (dto.pinned !== undefined) data.pinned = dto.pinned;
    if (dto.expiresAt !== undefined) data.expiresAt = dto.expiresAt;
    if (dto.attachments !== undefined) data.attachments = asJson(dto.attachments);

    const updated = await this.prisma.notice.update({ where: { id: notice.id }, data });

    await this.audit(
      ctx,
      'notice.update',
      String(notice.id),
      { title: updated.title, category: updated.category, pinned: updated.pinned, expiresAt: updated.expiresAt },
      {
        title: notice.title,
        category: notice.category,
        pinned: notice.pinned,
        expiresAt: notice.expiresAt,
      },
    );

    const [readCount, totalMembers, names, mine] = await Promise.all([
      this.prisma.noticeRead.count({ where: { noticeId: notice.id } }),
      this.roster.memberCounts([notice.classCode]).then((m) => m.get(notice.classCode) ?? 0),
      this.nameMap([notice.authorSno]),
      this.prisma.noticeRead.findUnique({
        where: { noticeId_personSno: { noticeId: notice.id, personSno: ctx.user.sno } },
        select: { id: true },
      }),
    ]);

    return serializeNoticeDetail(updated, {
      readCount,
      totalMembers,
      isRead: !!mine,
      authorName: names.get(updated.authorSno) ?? updated.authorSno,
    });
  }

  // ---------------------------------------------------------------- 软删

  async remove(rawId: string, ctx: AuthContext) {
    const notice = await this.findNoticeOrThrow(rawId);
    assertMember(notice.classCode, ctx);
    this.assertAuthorOrAdmin(notice, ctx);

    if (!notice.deletedAt) {
      await this.prisma.notice.update({ where: { id: notice.id }, data: { deletedAt: new Date() } });
    }
    await this.audit(ctx, 'notice.delete', String(notice.id), { title: notice.title, deleted: true });
    return { ok: true, id: String(notice.id), deleted: true };
  }

  // ---------------------------------------------------------------- 已读名单

  /** 已读/未读名单：分母 = 该班 active 成员（口径与 totalMembers 一致） */
  async reads(rawId: string, ctx: AuthContext): Promise<NoticeReadsResult> {
    const notice = await this.findNoticeOrThrow(rawId);
    assertOfficer(notice.classCode, ctx);

    const [roster, rows] = await Promise.all([
      this.roster.roster(notice.classCode),
      this.prisma.noticeRead.findMany({
        where: { noticeId: notice.id },
        select: { personSno: true, readAt: true },
        orderBy: { readAt: 'asc' },
      }),
    ]);
    const readAtBy = new Map(rows.map((r) => [r.personSno, r.readAt]));

    const read = roster
      .filter((m) => readAtBy.has(m.sno))
      .map((m) => ({ sno: m.sno, name: m.name, readAt: readAtBy.get(m.sno) as Date }));
    const unread = roster.filter((m) => !readAtBy.has(m.sno)).map((m) => ({ sno: m.sno, name: m.name }));

    return {
      noticeId: String(notice.id),
      title: notice.title,
      totalMembers: roster.length,
      readCount: read.length,
      unreadCount: unread.length,
      read,
      unread,
    };
  }

  // ---------------------------------------------------------------- 未读红点

  /** 未读数：一条 count 查询（reads 关系上做 none 过滤），不拉明细 */
  async unreadCount(classCodeRaw: string | undefined, ctx: AuthContext) {
    const scope = scopeForRead(ctx, classCodeRaw);
    const now = new Date();
    const where: Prisma.NoticeWhereInput = {
      deletedAt: null,
      status: 'published',
      AND: [
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        { reads: { none: { personSno: ctx.user.sno } } },
      ],
    };
    if (scope !== null) where.classCode = { in: scope };
    const count = await this.prisma.notice.count({ where });
    return { count };
  }

  // ---------------------------------------------------------------- 内部

  // ------------------------------------------------- 增量通知（App 轮询 / WS 补偿）

  /**
   * `GET /notices/pending?since=` —— 手机端增量拉取。
   *
   * ## 首装不弹历史（这是最容易写错的一条）
   *
   * `since` 缺省或 `'0'` 时**不返回任何 items**，只把当前 scope 内最大 id
   * 放进 `cursor.maxId` 让客户端存下来，下次带着它来。
   *
   * 为什么：新装的 App 如果按「since=0」去查，会把**历史上全部通知**
   * 当成"新消息"一次性弹出来。旧壳就是这么做的，用户首装就收到
   * 十几条过期通知。
   *
   * ## 过滤口径必须与列表一致
   *
   * 直接复用 `buildListWhere`，不要另写一套 where —— 两边口径一旦漂移，
   * 就会出现"列表里看不到但 App 弹了"或者反之。这是通知类功能最常见的 bug。
   *
   * ## id 用字符串传
   *
   * `Notice.id` 是 BigInt，超过 2^53 会精度丢失。全程以字符串进出。
   */
  async pending(
    query: PendingNoticesQuery,
    ctx: AuthContext,
  ): Promise<PendingNoticesResponse> {
    const now = new Date();
    // 复用列表口径：只补一个 since 条件
    const base = this.buildListWhere({ classCode: query.classCode }, ctx, now);

    // 先取本 scope 内最大 id —— 无论 primed 与否都要给（客户端靠它推进游标）
    const top = await this.prisma.notice.findFirst({
      where: base,
      orderBy: { id: 'desc' },
      select: { id: true },
    });
    let maxId = top ? String(top.id) : '0';

    const since = query.since ?? '0';
    const primed = since !== '0';

    const unreadTotal = await this.unreadTotalOf(query.classCode, ctx);

    // 首装：只回游标，不弹历史
    if (!primed) {
      return {
        serverTime: now.toISOString(),
        cursor: { since, maxId, primed: false },
        count: 0,
        unreadTotal,
        items: [],
      };
    }

    let sinceId: bigint;
    try {
      sinceId = BigInt(since);
    } catch {
      throw new BadRequestException({ code: 'bad_since', message: 'since 必须是数字' });
    }
    /*
      游标只前进不后退：最新一条被删除/过期后，当前可见最大 id 会小于客户端
      已确认的 since。此时若把较小的 maxId 下发，客户端会回退游标
      （Android 在 count=0 时无条件存 maxId），之后可能重复通知。
    */
    if (BigInt(maxId) < sinceId) maxId = since;

    const where: Prisma.NoticeWhereInput = {
      AND: [base, { id: { gt: sinceId } }],
    };

    const [count, rows] = await this.prisma.$transaction([
      this.prisma.notice.count({ where }),
      this.prisma.notice.findMany({
        where,
        orderBy: { id: 'desc' },
        take: query.limit ?? 5,
        select: {
          id: true,
          classCode: true,
          title: true,
          content: true,
          category: true,
          pinned: true,
          publishedAt: true,
          createdAt: true,
        },
      }),
    ]);

    /**
     * 最新在前还是最旧在前？
     * 取 `desc` + `limit` 拿到的是**最新 limit 条**（这才对 ——
     * 如果拿最旧的 5 条，用户看到的是迟到的消息，最新的反而要等下一轮）。
     * 但吐给客户端时按时间正序，方便它"逐条弹"或只弹最后一条。
     */
    const items: PendingNoticeItem[] = rows
      .slice()
      .reverse()
      .map((r) => ({
        id: String(r.id),
        classCode: r.classCode,
        title: r.title,
        body: excerptOf(r.content),
        category: r.category,
        pinned: r.pinned,
        link: '/notices',
        publishedAt: (r.publishedAt ?? r.createdAt).toISOString(),
      }));

    return {
      serverTime: now.toISOString(),
      cursor: { since, maxId, primed: true },
      count,
      unreadTotal,
      items,
    };
  }

  /** 未读数（全部 scope，供 App 改角标） */
  private async unreadTotalOf(
    classCodeRaw: string | undefined,
    ctx: AuthContext,
  ): Promise<number> {
    const { count } = await this.unreadCount(classCodeRaw, ctx);
    return count;
  }

  private assertAuthorOrAdmin(notice: Notice, ctx: AuthContext): void {
    if (notice.authorSno === ctx.user.sno) return;
    // 班委能管理所有通知（2026-12-06 改：原来只有 class_admin 能改别人的）
    assertOfficer(notice.classCode, ctx);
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
      targetType: 'notice',
      targetId,
      after: asJson(after),
    };
    if (before) data.before = asJson(before);
    await this.prisma.auditLog.create({ data });
  }
}
