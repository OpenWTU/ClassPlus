/**
 * identity 域服务 · 花名册 / 组织 / 审计 / 统计
 *
 * 口径（见 docs/05-API契约.md 第 1 节 + packages/shared）：
 * - 落库角色是 identity 段（admin/officer/member/guest），对外一律 `IDENTITY_TO_EXTERNAL` 归一。
 * - 可见范围 = 当前用户 AuthContext.workspaces 里的班（平台管理员全见）；读接口登录即可，
 *   写接口额外在服务层再校验一次「本班 class_admin」，不只依赖守卫（守卫对跨班 slug 是取最大秩）。
 * - 审计写 `platform_audit_log`，targetType='person'，targetId=学号。
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@classplus/db';
import type { AuthContext, IdentityRole, Paged } from '@classplus/shared';
import { IDENTITY_TO_EXTERNAL, roleRank } from '@classplus/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthService } from '../../auth/auth.service';
import { hashPassword } from '../../common/crypto';
import {
  DEFAULT_INVITE_PASSWORD,
  EXTERNAL_TO_IDENTITY,
} from './identity.dto';
import type {
  AuditQuery,
  CreatePersonInput,
  PersonListQuery,
  StatsQuery,
  UpdatePersonInput,
} from './identity.dto';
import { normalizeRole } from '@classplus/shared';

// ---------------------------------------------------------------------------
// 对外形状
// ---------------------------------------------------------------------------

export interface PersonItem {
  id: string;
  sno: string;
  name: string;
  gender: string;
  phone: string | null;
  status: string;
  classCode: string;
  className: string;
  role: string;
  duty: string | null;
}

export interface MembershipView {
  id: string;
  orgCode: string;
  orgName: string;
  orgType: string;
  role: string;
  duty: string | null;
  status: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface PersonDetail extends Omit<PersonItem, 'classCode' | 'className' | 'role' | 'duty'> {
  email: string | null;
  createdAt: string;
  updatedAt: string;
  extras: Record<string, string | null>;
  memberships: MembershipView[];
  /** 主导班级（用于列表卡片回显；无成员关系时为 null） */
  classCode: string | null;
  className: string | null;
  role: string | null;
  duty: string | null;
}

export interface ClassItem {
  code: string;
  name: string;
  memberCount: number;
  role: string;
}

export interface OrgUnitNode {
  id: string;
  code: string;
  name: string;
  type: string;
  path: string;
  children: OrgUnitNode[];
}

/** 组装树时的内部节点：parentId 只在内存里用，不下发 */
interface TreeNode extends OrgUnitNode {
  parentId: string | null;
}

export interface AuditItem {
  id: string;
  actorSno: string;
  action: string;
  targetType: string;
  targetId: string;
  before: unknown;
  after: unknown;
  ip: string | null;
  createdAt: string;
}

export interface IdentityStats {
  members: number;
  active: number;
  officers: number;
  admins: number;
  left: number;
}

/** 审计可见性上限：单个班规模远小于此值，避免极端情况下拼出巨型 IN */
const AUDIT_SNO_LIMIT = 3000;

@Injectable()
export class IdentityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  // =========================================================================
  // 花名册
  // =========================================================================

  async listPersons(ctx: AuthContext, query: PersonListQuery): Promise<Paged<PersonItem>> {
    const codes = this.scopeCodes(ctx, query.classCode);
    const where: Prisma.MembershipWhereInput = this.liveMembershipWhere(codes);
    const q = query.q?.trim();
    if (q) {
      where.person = {
        OR: [
          { sno: { contains: q, mode: 'insensitive' } },
          { name: { contains: q } },
        ],
      };
    }

    const { page, size } = query;
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.membership.count({ where }),
      this.prisma.membership.findMany({
        where,
        include: { person: true, orgUnit: true },
        orderBy: [{ orgUnit: { code: 'asc' } }, { person: { sno: 'asc' } }],
        skip: (page - 1) * size,
        take: size,
      }),
    ]);

    return { items: rows.map(toPersonItem), total, page, size };
  }

  async getPerson(ctx: AuthContext, sno: string): Promise<PersonDetail> {
    const person = await this.prisma.person.findUnique({
      where: { sno },
      include: {
        extras: { orderBy: { k: 'asc' } },
        memberships: { include: { orgUnit: true }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!person) throw new NotFoundException({ code: 'person_not_found', message: '学号不存在' });

    const visibleCodes = new Set(ctx.workspaces.map((w) => w.code));
    const visibleMemberships = ctx.platform
      ? person.memberships
      : person.memberships.filter((m) => visibleCodes.has(m.orgUnit.code));
    const classMemberships = visibleMemberships.filter((m) => m.orgUnit.type === 'class');
    if (!this.canSee(ctx, classMemberships.map((m) => m.orgUnit.code))) {
      // 不在任何可见班里的同学，对外一律当作不存在，避免学号被逐个试探
      throw new NotFoundException({ code: 'person_not_found', message: '学号不存在' });
    }

    const extras: Record<string, string | null> = {};
    for (const e of person.extras) extras[e.k] = e.v ?? null;

    const primary = classMemberships.find((m) => m.status === 'active') ?? classMemberships[0] ?? null;

    return {
      id: String(person.id),
      sno: person.sno,
      name: person.name,
      gender: person.gender,
      phone: person.phone ?? null,
      email: person.email ?? null,
      status: person.status,
      createdAt: person.createdAt.toISOString(),
      updatedAt: person.updatedAt.toISOString(),
      extras,
      memberships: visibleMemberships.map((m) => ({
        id: String(m.id),
        orgCode: m.orgUnit.code,
        orgName: m.orgUnit.name,
        orgType: m.orgUnit.type,
        role: IDENTITY_TO_EXTERNAL[m.role],
        duty: m.duty ?? null,
        status: m.status,
        effectiveFrom: m.effectiveFrom.toISOString(),
        effectiveTo: m.effectiveTo ? m.effectiveTo.toISOString() : null,
      })),
      classCode: primary?.orgUnit.code ?? null,
      className: primary?.orgUnit.name ?? null,
      role: primary ? IDENTITY_TO_EXTERNAL[primary.role] : null,
      duty: primary?.duty ?? null,
    };
  }

  async createPerson(ctx: AuthContext, input: CreatePersonInput, ip?: string): Promise<PersonItem> {
    this.assertClassAdmin(ctx, input.classCode);

    const org = await this.prisma.orgUnit.findUnique({ where: { code: input.classCode } });
    if (!org || org.type !== 'class' || org.status !== 'active') {
      throw new NotFoundException({ code: 'class_not_found', message: '班级不存在或已停用' });
    }

    const exists = await this.prisma.person.findUnique({ where: { sno: input.sno } });
    if (exists) throw new ConflictException({ code: 'sno_exists', message: `学号 ${input.sno} 已存在` });

    const role = this.identityRole(input.role);
    const passwordHash = await hashPassword(DEFAULT_INVITE_PASSWORD);

    let person: {
      id: bigint;
      sno: string;
      name: string;
      gender: string;
      phone: string | null;
      status: string;
    };
    try {
      person = await this.prisma.$transaction(async (tx) => {
        const created = await tx.person.create({
          data: {
            sno: input.sno,
            name: input.name,
            gender: input.gender,
            phone: input.phone?.trim() || null,
          },
        });
        await tx.account.create({
          data: {
            personId: created.id,
            provider: 'local',
            subject: created.sno,
            passwordHash,
            mustChangePassword: true,
          },
        });
        await tx.membership.create({
          data: {
            personId: created.id,
            orgUnitId: org.id,
            role,
            duty: input.duty?.trim() || null,
            grantedBy: ctx.user.sno,
          },
        });
        return created;
      });
    } catch (e) {
      // 并发下唯一键仲裁：学号 / (provider,subject) 都可能撞
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException({ code: 'sno_exists', message: `学号 ${input.sno} 已存在` });
      }
      throw e;
    }

    await this.audit(ctx, 'person.create', person.sno, null, {
      sno: person.sno,
      name: person.name,
      gender: person.gender,
      phone: person.phone,
      status: person.status,
      classCode: org.code,
      role: IDENTITY_TO_EXTERNAL[role],
      duty: input.duty?.trim() || null,
    }, ip);
    this.auth.invalidate(person.id);

    return {
      id: String(person.id),
      sno: person.sno,
      name: person.name,
      gender: person.gender,
      phone: person.phone ?? null,
      status: person.status,
      classCode: org.code,
      className: org.name,
      role: IDENTITY_TO_EXTERNAL[role],
      duty: input.duty?.trim() || null,
    };
  }

  async updatePerson(
    ctx: AuthContext,
    sno: string,
    patch: UpdatePersonInput,
    ip?: string,
  ): Promise<PersonItem> {
    const person = await this.prisma.person.findUnique({
      where: { sno },
      include: { memberships: { include: { orgUnit: true } } },
    });
    if (!person) throw new NotFoundException({ code: 'person_not_found', message: '学号不存在' });

    const classMemberships = person.memberships.filter((m) => m.orgUnit.type === 'class');
    if (!this.canSee(ctx, classMemberships.map((m) => m.orgUnit.code))) {
      throw new NotFoundException({ code: 'person_not_found', message: '学号不存在' });
    }

    const touchesMembership = patch.role !== undefined || patch.duty !== undefined;
    const targetClass = patch.classCode
      ?? (touchesMembership ? this.defaultAdminClass(ctx) : classMemberships[0]?.orgUnit.code);

    // 任何写都要有本班管理权；只改姓名/电话也必须落在一个自己管得着的班里
    this.assertClassAdmin(ctx, targetClass);

    const org = targetClass
      ? await this.prisma.orgUnit.findUnique({ where: { code: targetClass } })
      : null;
    if (targetClass && (!org || org.type !== 'class')) {
      throw new NotFoundException({ code: 'class_not_found', message: '班级不存在' });
    }

    const personData: Prisma.PersonUpdateInput = {};
    if (patch.name !== undefined) personData.name = patch.name;
    if (patch.gender !== undefined) personData.gender = patch.gender;
    if (patch.phone !== undefined) personData.phone = patch.phone?.trim() || null;
    if (patch.status !== undefined) personData.status = patch.status;

    const current =
      classMemberships.find(
        (m) =>
          org &&
          m.orgUnitId === org.id &&
          m.status === 'active' &&
          (!m.effectiveTo || m.effectiveTo > new Date()),
      ) ?? null;
    const before = {
      name: person.name,
      gender: person.gender,
      phone: person.phone,
      status: person.status,
      classCode: targetClass ?? null,
      role: current ? IDENTITY_TO_EXTERNAL[current.role] : null,
      duty: current?.duty ?? null,
    };

    // 未加入该班且本次不改角色/职务：返回与审计里的角色保持 null，不能假装成了 member
    const hasActiveMembership = Boolean(current) || (Boolean(org) && touchesMembership);
    const desiredRole = patch.role !== undefined ? this.identityRole(patch.role) : current?.role ?? null;
    const nextRole = desiredRole ?? 'member';
    const nextDuty = patch.duty !== undefined ? patch.duty?.trim() || null : current?.duty ?? null;
    const roleChanged = patch.role !== undefined && IDENTITY_TO_EXTERNAL[nextRole] !== before.role;
    const dutyChanged = patch.duty !== undefined && nextDuty !== before.duty;

    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(personData).length > 0) {
        await tx.person.update({ where: { id: person.id }, data: personData });
      }
      // classCode 是 role/duty 的落点；只改姓名/电话/状态时不能顺手把人加进另一个班
      if (org && touchesMembership) {
        await tx.membership.upsert({
          where: { personId_orgUnitId: { personId: person.id, orgUnitId: org.id } },
          create: {
            personId: person.id,
            orgUnitId: org.id,
            role: nextRole,
            duty: nextDuty,
            grantedBy: ctx.user.sno,
          },
          update: { role: nextRole, duty: nextDuty, status: 'active', effectiveTo: null },
        });
      }
    });

    const after = {
      name: patch.name ?? person.name,
      gender: patch.gender ?? person.gender,
      phone: patch.phone !== undefined ? patch.phone?.trim() || null : person.phone,
      status: patch.status ?? person.status,
      classCode: targetClass ?? null,
      role: hasActiveMembership ? IDENTITY_TO_EXTERNAL[nextRole] : null,
      duty: nextDuty,
    };

    const otherChanged =
      patch.name !== undefined ||
      patch.gender !== undefined ||
      patch.phone !== undefined ||
      patch.status !== undefined;
    if (roleChanged) await this.audit(ctx, 'person.role_update', person.sno, before, after, ip);
    else if (dutyChanged) await this.audit(ctx, 'person.duty_update', person.sno, before, after, ip);
    if (otherChanged) await this.audit(ctx, 'person.update', person.sno, before, after, ip);

    // 角色/状态会影响该同学自己的工作区上下文，立刻失效缓存
    this.auth.invalidate(person.id);

    return {
      id: String(person.id),
      sno: person.sno,
      name: after.name,
      gender: after.gender,
      phone: after.phone ?? null,
      status: after.status,
      classCode: org?.code ?? '',
      className: org?.name ?? '',
      // 返回体保持 PersonItem.role: string 的既有契约（未入班者仍回显默认角色），
      // 审计 after.role 已按实际 membership 记 null
      role: IDENTITY_TO_EXTERNAL[nextRole],
      duty: after.duty,
    };
  }

  // =========================================================================
  // 班级 / 组织
  // =========================================================================

  async listClasses(ctx: AuthContext): Promise<ClassItem[]> {
    if (!ctx.workspaces.length) return [];
    const codes = ctx.workspaces.map((w) => w.code);
    const orgs = await this.prisma.orgUnit.findMany({
      where: { type: 'class', code: { in: codes } },
      select: { id: true, code: true, name: true },
    });
    const byCode = new Map(orgs.map((o) => [o.code, o]));
    const ids = orgs.map((o) => o.id);
    const now = new Date();
    const grouped = ids.length
      ? await this.prisma.membership.groupBy({
          by: ['orgUnitId'],
          where: {
            orgUnitId: { in: ids },
            status: 'active',
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
          },
          _count: { _all: true },
        })
      : [];
    const counts = new Map(grouped.map((g) => [String(g.orgUnitId), g._count._all]));

    return [...ctx.workspaces]
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((w) => {
        const org = byCode.get(w.code);
        return {
          code: w.code,
          name: org?.name ?? w.name,
          memberCount: org ? counts.get(String(org.id)) ?? 0 : 0,
          role: w.role,
        };
      });
  }

  async orgTree(ctx: AuthContext): Promise<OrgUnitNode[]> {
    const all = await this.prisma.orgUnit.findMany({
      where: { status: 'active' },
      orderBy: [{ path: 'asc' }, { sortOrder: 'asc' }],
      select: { id: true, parentId: true, code: true, name: true, type: true, path: true },
    });

    /**
     * 非平台用户只返回其可见班级及其祖先链，不暴露其它学院/年级/班级。
     * path 是祖先 id 链 + 自身 id，从可见班级的 path 收集全部节点即可。
     */
    let rows = all;
    if (!ctx.platform) {
      const visible = new Set(ctx.workspaces.map((w) => w.code));
      const keep = new Set<string>();
      for (const r of all) {
        if (r.type === 'class' && visible.has(r.code)) {
          for (const id of r.path.split('/').filter(Boolean)) keep.add(id);
        }
      }
      rows = all.filter((r) => keep.has(String(r.id)));
    }

    const byId = new Map<string, TreeNode>();
    for (const r of rows) {
      byId.set(String(r.id), {
        id: String(r.id),
        parentId: r.parentId ? String(r.parentId) : null,
        code: r.code,
        name: r.name,
        type: r.type,
        path: r.path,
        children: [],
      });
    }

    const roots: OrgUnitNode[] = [];
    for (const node of byId.values()) {
      // parent_id 是权威来源；ETL 分批导入时可能只写了 path（id 链），用它兜底
      const parent = (node.parentId ? byId.get(node.parentId) : undefined)
        ?? this.parentFromPath(node.path, byId);
      const { parentId: _pid, ...rest } = node;
      if (parent && parent.id !== node.id) parent.children.push(rest);
      else roots.push(rest);
    }
    return roots;
  }

  /** path 形如 `/1/7/12`（id 链），取最近一个能在映射里找到的祖先 id */
  private parentFromPath(path: string, byId: Map<string, TreeNode>): TreeNode | undefined {
    const segs = path.split('/').filter(Boolean);
    for (let i = segs.length - 2; i >= 0; i -= 1) {
      const hit = byId.get(segs[i]);
      if (hit) return hit;
    }
    return undefined;
  }

  // =========================================================================
  // 审计 / 统计
  // =========================================================================

  async listAudit(ctx: AuthContext, query: AuditQuery): Promise<Paged<AuditItem>> {
    const where: Prisma.AuditLogWhereInput = {};
    if (query.targetType) where.targetType = query.targetType;
    else where.targetType = 'person';
    if (query.targetId) where.targetId = query.targetId;
    if (query.action) where.action = { contains: query.action };
    if (query.actorSno) where.actorSno = query.actorSno;

    if (!ctx.platform) {
      const snos = await this.visibleSnos(ctx);
      where.OR = [{ targetId: { in: snos } }, { actorSno: { in: snos } }];
    }

    const { page, size } = query;
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * size,
        take: size,
      }),
    ]);

    return {
      items: rows.map((r) => ({
        id: String(r.id),
        actorSno: r.actorSno,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        before: r.before,
        after: r.after,
        ip: r.ip,
        createdAt: r.createdAt.toISOString(),
      })),
      total,
      page,
      size,
    };
  }

  async stats(ctx: AuthContext, query: StatsQuery): Promise<IdentityStats> {
    const codes = this.scopeCodes(ctx, query.classCode);
    const rows = await this.prisma.membership.findMany({
      where: this.liveMembershipWhere(codes),
      select: { role: true, person: { select: { status: true } } },
    });

    const out: IdentityStats = { members: rows.length, active: 0, officers: 0, admins: 0, left: 0 };
    for (const r of rows) {
      if (r.person.status === 'active') out.active += 1;
      if (r.person.status === 'left') out.left += 1;
      if (r.role === 'officer') out.officers += 1;
      if (r.role === 'admin') out.admins += 1;
    }
    return out;
  }

  // =========================================================================
  // 内部
  // =========================================================================

  /**
   * 花名册/统计/审计统一口径：active 且未过期的班内成员关系。
   * 与登录上下文（buildContext 按 effectiveTo 收窄）保持一致。
   */
  private liveMembershipWhere(codes: string[] | null): Prisma.MembershipWhereInput {
    return {
      status: 'active',
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }],
      orgUnit: { type: 'class', ...(codes ? { code: { in: codes } } : {}) },
    };
  }

  /** 可见班集合：显式 classCode 校验可见性后收窄；未指定时返回用户全部可见班；平台管理员回 null（不设限） */
  private scopeCodes(ctx: AuthContext, classCode?: string): string[] | null {
    if (classCode) {
      if (!this.canSee(ctx, [classCode])) {
        throw new ForbiddenException({ code: 'class_not_visible', message: '无权查看该班级' });
      }
      return [classCode];
    }
    return ctx.platform ? null : ctx.workspaces.map((w) => w.code);
  }

  private canSee(ctx: AuthContext, codes: string[]): boolean {
    if (ctx.platform) return true;
    const visible = new Set(ctx.workspaces.map((w) => w.code));
    return codes.some((c) => visible.has(c));
  }

  /** 服务层再判一次本班管理员：守卫只取最大秩，跨班 slug 会放过 */
  private assertClassAdmin(ctx: AuthContext, classCode?: string): void {
    if (ctx.platform) return;
    if (!classCode) {
      throw new BadRequestException({ code: 'class_required', message: '需要指定 classCode' });
    }
    const ws = ctx.workspaces.find((w) => w.code === classCode);
    if (!ws || roleRank(ws.role) < roleRank('class_admin')) {
      throw new ForbiddenException({ code: 'insufficient_role', message: '需要本班班长权限' });
    }
  }

  /** 没显式给 classCode 时，取操作者唯一可管理的班 */
  private defaultAdminClass(ctx: AuthContext): string {
    if (ctx.platform) {
      // 平台管理员可见所有班，猜一个必然出错，直接要求显式指定
      throw new BadRequestException({ code: 'class_required', message: '改角色/职务需要指定 classCode' });
    }
    const managed = ctx.workspaces.filter((w) => roleRank(w.role) >= roleRank('class_admin'));
    if (managed.length === 1) return managed[0].code;
    if (managed.length === 0) {
      throw new ForbiddenException({ code: 'insufficient_role', message: '需要本班班长权限' });
    }
    throw new BadRequestException({ code: 'class_required', message: '你管理多个班级，请指定 classCode' });
  }

  private identityRole(raw?: string): IdentityRole {
    return EXTERNAL_TO_IDENTITY[normalizeRole(raw ?? 'student')];
  }

  private async visibleSnos(ctx: AuthContext): Promise<string[]> {
    const codes = ctx.workspaces.map((w) => w.code);
    if (!codes.length) return [];
    const rows = await this.prisma.membership.findMany({
      where: this.liveMembershipWhere(codes),
      select: { person: { select: { sno: true } } },
      take: AUDIT_SNO_LIMIT,
    });
    return rows.map((r) => r.person.sno);
  }

  private async audit(
    ctx: AuthContext,
    action: string,
    targetId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
    ip?: string,
  ): Promise<void> {
    const data: Prisma.AuditLogCreateInput = {
      actorSno: ctx.user.sno,
      action,
      targetType: 'person',
      targetId,
      after: after as Prisma.InputJsonValue,
      ip: ip ?? null,
    };
    // 新增类操作没有 before：留 SQL NULL，不写 JSON null，方便前端区分
    if (before !== null) data.before = before as Prisma.InputJsonValue;
    await this.prisma.auditLog.create({ data });
  }
}

function toPersonItem(
  row: {
    person: { id: bigint; sno: string; name: string; gender: string; phone: string | null; status: string };
    orgUnit: { code: string; name: string };
    role: IdentityRole;
    duty: string | null;
  },
): PersonItem {
  return {
    id: String(row.person.id),
    sno: row.person.sno,
    name: row.person.name,
    gender: row.person.gender,
    phone: row.person.phone ?? null,
    status: row.person.status,
    classCode: row.orgUnit.code,
    className: row.orgUnit.name,
    role: IDENTITY_TO_EXTERNAL[row.role],
    duty: row.duty ?? null,
  };
}
