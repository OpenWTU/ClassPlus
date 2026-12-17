import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { roleRank } from '@classplus/shared';
import type { AuthContext, FileSpace } from '@classplus/shared';
import type { PrismaService } from '../../prisma/prisma.service';
import { accessRank, normalizeRelPath, resolveAccess, type SpaceAccess } from './file.policy';

/**
 * 文件夹级访问策略。
 *
 * 班务区里哪些东西能给全班看、哪些只能班委看，是会变的 —— 报销材料、评优名单
 * 这类含隐私的东西，班长应该能自己决定「这个文件夹只让班委看」，而不是靠代码里
 * 写死某个 space 一律受限。
 *
 * 三档，写在 `file_acl` 表里，从当前路径往上找**最近**的一条生效：
 *
 *   open          公开      成员可看文件名 + 内容
 *   files-only    仅文件名  成员只看得到文件名，下载/预览/版本要班委
 *   officer-only  仅班委    成员连文件名都看不到
 *
 * 没有匹配的 ACL 就用 space 的默认规则（班务/公共：成员可读，班委可写）。
 */
export const ACL_MODES = ['open', 'files-only', 'officer-only'] as const;
export type AclMode = (typeof ACL_MODES)[number];

export const ACL_LABEL: Record<AclMode, string> = {
  open: '公开',
  'files-only': '仅文件名',
  'officer-only': '仅班委',
};

export const ACL_HINT: Record<AclMode, string> = {
  open: '全班都能看文件名和内容',
  'files-only': '同学只看得到文件名，下载和预览要班委权限',
  'officer-only': '同学完全看不到这个文件夹',
};

/** 从 path 往上找最近的 ACL；返回 null 表示没设过，走默认 */
export async function loadAcl(
  prisma: PrismaService,
  classCode: string,
  space: FileSpace,
  relPath: string,
): Promise<{ path: string; mode: AclMode } | null> {
  /**
   * 精确列出 relPath 的**每一级祖先**（含 '' 根和 relPath 自己），再按长度取最长。
   *
   * 原来用 `relPath LIKE path || '/%'`：`path` 是库里的值，一旦某个文件夹名字里
   * 带 `%` 或 `_`，它就成了通配符 —— 叫 `%` 的文件夹会产生 `%/%`，匹配所有路径，
   * 一条 ACL 就能把整个空间锁死或放开。`normalizeRelPath` 不拦这两个字符，所以
   * 这里改成枚举祖先做等值匹配，从根上不用 LIKE。
   */
  const ancestors: string[] = [''];
  {
    let acc = '';
    for (const seg of relPath.split('/')) {
      if (!seg) continue;
      acc = acc ? `${acc}/${seg}` : seg;
      ancestors.push(acc);
    }
  }

  const rows = await prisma.$queryRaw<
    { path: string; mode: string }[]
  >`SELECT path, mode FROM file_acl
     WHERE class_code = ${classCode} AND space = ${space}
       AND path = ANY(${ancestors}::text[])
     ORDER BY length(path) DESC
     LIMIT 1`;
  const hit = rows[0];
  if (!hit) return null;
  // 兜底取最严的一档：库里出现未知值（比如将来加档位后回滚）时，宁可收紧也别静默放开
  const mode = (ACL_MODES as readonly string[]).includes(hit.mode)
    ? (hit.mode as AclMode)
    : 'officer-only';
  return { path: hit.path, mode };
}

/**
 * 批量取出本空间所有 ACL，用于**列表级**过滤。
 *
 * `officer-only` 的语义是「同学完全看不到这个文件夹」，但 `list()` 只对当前
 * 请求的 prefix 求一次 `canRead` —— 父目录里那些被设为 officer-only 的子文件夹
 * 仍会作为一行出现，点进去才 403。文案和实际不一致。
 */
export async function loadAclMap(
  prisma: PrismaService,
  classCode: string,
  space: FileSpace,
): Promise<{ path: string; mode: AclMode }[]> {
  if (space === 'personal') return [];
  const rows = await prisma.$queryRaw<{ path: string; mode: string }[]>`
    SELECT path, mode FROM file_acl
    WHERE class_code = ${classCode} AND space = ${space}
    ORDER BY length(path)`;
  return rows.map((r) => ({
    path: r.path,
    mode: (ACL_MODES as readonly string[]).includes(r.mode) ? (r.mode as AclMode) : 'officer-only',
  }));
}

/** 在已加载的 ACL 列表里找某路径最近的一条（纯内存，给列表过滤用） */
export function matchAcl(list: { path: string; mode: AclMode }[], relPath: string): AclMode | null {
  let best: AclMode | null = null;
  let bestLen = -1;
  for (const item of list) {
    const hit = item.path === '' || relPath === item.path || relPath.startsWith(`${item.path}/`);
    if (hit && item.path.length > bestLen) {
      best = item.mode;
      bestLen = item.path.length;
    }
  }
  return best;
}

/** 把 ACL 套到基础权限上 */
export function applyAcl(access: SpaceAccess, mode: AclMode | null, rank: number): SpaceAccess {
  if (!mode) return access;
  const officer = rank >= roleRank('class_officer');
  // open 是**显式放开**：班务区默认只给文件名，班长点了「公开」才给内容
  if (mode === 'open') {
    return { ...access, canRead: true, canReadContent: true, canWrite: access.canWrite, canManageOthers: officer };
  }
  if (mode === 'files-only') {
    return {
      ...access,
      canRead: true,
      // 班委照常；同学只能看文件名
      canReadContent: officer,
      /**
       * **不动写权限**。
       *
       * 原来写成 `access.canWrite && officer`，于是公共空间某个文件夹设成
       * 「仅文件名」后，同学连上传都被禁了 —— 而需求原文是「公共就都能传都能写」。
       * 「内容可见性」和「能不能写」是两件事，不该被一个开关绑死。
       */
      canWrite: access.canWrite,
      canManageOthers: officer,
    };
  }
  // officer-only：同学连文件名都看不到
  return {
    ...access,
    canRead: officer,
    canReadContent: officer,
    canWrite: officer,
    canManageOthers: officer,
  };
}

/** resolveAccess + ACL 一步到位（service 里统一用这个） */
export async function resolveAccessWithAcl(
  prisma: PrismaService,
  ctx: AuthContext,
  classCode: string,
  space: FileSpace,
  relPath: string,
): Promise<SpaceAccess & { aclMode: AclMode | null; aclPath: string | null }> {
  const base = resolveAccess(ctx, classCode, space, relPath);
  // 个人空间不参与 ACL：本来就是只有本人能看
  if (space === 'personal') {
    return { ...base, aclMode: null, aclPath: null };
  }
  const acl = await loadAcl(prisma, classCode, space, relPath);
  // 与 resolveAccess 用同一个 rank 口径，别在这里另写一份（roleRank 对
  // site_admin/college_admin 会塌缩成 student=1，而 effectiveRank 给 5，两套会打架）
  const rank = accessRank(ctx, classCode);
  return { ...applyAcl(base, acl?.mode ?? null, rank), aclMode: acl?.mode ?? null, aclPath: acl?.path ?? null };
}

/**
 * ACL 读写前的统一闸门。
 *
 * `@RequireRole('class_admin')` 只回答「这个人在**某个**工作区够不够班长」，
 * 守卫里取的是所有工作区 rank 的最大值 —— 不绑 classCode。少了这一层，
 * A 班班长就能 `PUT {classCode:'B班'}` 把 B 班的班务区设成 open（全班可见报销材料），
 * 或者设成 officer-only 把 B 班同学锁死。
 */
export function assertAclManageable(ctx: AuthContext, classCode: string, space: FileSpace): void {
  if (space === 'personal') {
    throw new ForbiddenException({ code: 'personal_no_acl', message: '个人空间不支持设置文件夹权限' });
  }
  if (accessRank(ctx, classCode) < roleRank('class_admin')) {
    throw new ForbiddenException({ code: 'not_class_admin', message: '只有本班班长及以上可以设置文件夹权限' });
  }
}

/** 设置某文件夹的访问策略（班长及以上） */
export async function setAcl(
  prisma: PrismaService,
  ctx: AuthContext,
  classCode: string,
  space: FileSpace,
  relPath: string,
  mode: AclMode,
): Promise<{ path: string; mode: AclMode }> {
  assertAclManageable(ctx, classCode, space);
  // 必须归一化：祖先匹配是精确等值，存成 '考勤/' 就永远匹配不上，界面却显示"已设"
  const path = normalizeRelPath(relPath);

  /**
   * 目录必须存在（根比较特殊，一定允许）。
   *
   * 但「存在」有两种形态：显式的目录行，或者**路径下有文件**。
   * 旧站导入只写了文件、没写目录行（`报销/` 就没有 isDir 的行），
   * 前端靠前缀合成目录树。只认目录行的话，班长给这类目录设权限会被
   * 直接拒成「文件夹不存在」，等于这个功能对历史数据全废。
   */
  if (path) {
    const dir = await prisma.fileObject.findUnique({
      where: { classCode_space_path: { classCode, space, path } },
      select: { isDir: true, deletedAt: true },
    });
    if (dir && !dir.deletedAt) {
      if (!dir.isDir) {
        throw new BadRequestException({ code: 'not_a_folder', message: '只能给文件夹设置权限' });
      }
    } else {
      // 没有目录行 → 看有没有子项（有就说明是个隐式目录）
      const child = await prisma.fileObject.count({
        where: { classCode, space, deletedAt: null, path: { startsWith: `${path}/` } },
      });
      if (child === 0) {
        throw new NotFoundException({ code: 'folder_not_found', message: '文件夹不存在' });
      }
    }
  }

  /**
   * 时间戳传 `Date` 而不是 SQL 的 `now()`。
   *
   * `updated_at` 是 `timestamp`（无时区），而 `now()` 返回 `timestamptz` ——
   * 赋值时 Postgres 按**会话时区**（Asia/Shanghai）转换，于是把北京时间
   * 写进了本该存 UTC 的列。Prisma 读回来按 UTC 解释，界面就比实际晚 8 小时。
   * 传 JS Date 由 Prisma 参数化，存的必然是 UTC。
   */
  const at = new Date();
  await prisma.$executeRaw`
    INSERT INTO file_acl (class_code, space, path, mode, updated_by, updated_at)
    VALUES (${classCode}, ${space}, ${path}, ${mode}, ${ctx.user.sno}, ${at})
    ON CONFLICT (class_code, space, path)
    DO UPDATE SET mode = ${mode}, updated_by = ${ctx.user.sno}, updated_at = ${at}`;
  return { path, mode };
}

/** 清掉某文件夹自己的策略（回退到继承上级） */
export async function clearAcl(
  prisma: PrismaService,
  ctx: AuthContext,
  classCode: string,
  space: FileSpace,
  relPath: string,
): Promise<void> {
  assertAclManageable(ctx, classCode, space);
  const path = normalizeRelPath(relPath);
  await prisma.$executeRaw`
    DELETE FROM file_acl WHERE class_code = ${classCode} AND space = ${space} AND path = ${path}`;
}

/** 列出本空间所有已设策略（前端目录树标锁用） */
export async function listAcls(
  prisma: PrismaService,
  ctx: AuthContext,
  classCode: string,
  space: FileSpace,
): Promise<{ path: string; mode: AclMode; updatedBy: string; updatedAt: Date }[]> {
  assertAclManageable(ctx, classCode, space);
  const rows = await prisma.$queryRaw<
    { path: string; mode: string; updated_by: string; updated_at: Date }[]
  >`SELECT path, mode, updated_by, updated_at FROM file_acl
     WHERE class_code = ${classCode} AND space = ${space}
     ORDER BY length(path), path`;
  return rows.map((r) => ({
    path: r.path,
    mode: (ACL_MODES as readonly string[]).includes(r.mode) ? (r.mode as AclMode) : 'officer-only',
    updatedBy: r.updated_by,
    updatedAt: r.updated_at,
  }));
}
