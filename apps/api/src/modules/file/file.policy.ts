import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { roleRank } from '@classplus/shared';
import type { AuthContext, FileSpace } from '@classplus/shared';
import { UPLOAD_ID_RE } from './file.schemas';

/**
 * 逻辑路径（space 内相对路径）总长度上限。
 * 契约允许 512，但对象键 `ws/<classCode>/<space>/<path>` 要写进
 * FileVersion.objectKey VarChar(512)：3+32+1+8+1+440 = 485，留足余量。
 */
const MAX_PATH_LEN = 440;
const MAX_SEGMENT_LEN = 200;

/**
 * 归一化 space 内的逻辑相对路径。
 * 拒绝：反斜杠穿越、`..`/`.`、控制字符、空段丢空后仍非法的段、超长。
 * 返回值无前导 `/`，无尾随 `/`；空字符串表示 space 根。
 */
export function normalizeRelPath(raw: string | null | undefined): string {
  const input = (raw ?? '').trim();
  if (!input) return '';
  if (/[\u0000-\u001f\u007f]/.test(input)) {
    throw new BadRequestException({ code: 'bad_path', message: '路径包含非法控制字符' });
  }
  const unified = input.replace(/\\/g, '/');
  const segments: string[] = [];
  for (const seg of unified.split('/')) {
    if (!seg) continue;
    if (seg === '.' || seg === '..') {
      throw new BadRequestException({ code: 'bad_path', message: '路径不得包含 . 或 ..' });
    }
    if (seg.length > MAX_SEGMENT_LEN) {
      throw new BadRequestException({ code: 'bad_path', message: '路径层级过长' });
    }
    segments.push(seg);
  }
  const joined = segments.join('/');
  if (joined.length > MAX_PATH_LEN) {
    throw new BadRequestException({ code: 'bad_path', message: '路径过长' });
  }
  return joined;
}

export function basenameOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? relPath : relPath.slice(idx + 1);
}

export function parentOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx === -1 ? '' : relPath.slice(0, idx);
}

/** 拼路径（不校验，调用方已归一化） */
export function joinRel(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

export function assertUploadId(uploadId: string): string {
  if (!UPLOAD_ID_RE.test(uploadId)) {
    throw new BadRequestException({ code: 'bad_upload_id', message: 'uploadId 非法' });
  }
  return uploadId;
}

export interface SpaceAccess {
  /** 是否本班成员或平台管理员 */
  isMember: boolean;
  platform: boolean;
  role: string;
  /** 能看到文件名/目录结构 */
  canRead: boolean;
  /**
   * 能看到**文件内容**（下载、预览、版本历史）。
   *
   * 班务区（admin）里放的是报销、评优材料这类含隐私的东西，
   * 同学只需要知道「有这份文件」，不该把内容拉下来 —— 所以 admin 空间
   * 对同学只开 canRead，canReadContent 要班委及以上。
   */
  canReadContent: boolean;
  canWrite: boolean;
  /** 班委及以上：可以管理别人的文件（删除、加锁强制解锁等） */
  canManageOthers: boolean;
}

/**
 * 工作区内的有效等级。
 * 注意：shared 的 `roleRank` 只认外部成员角色（class_admin/class_officer/student/guest），
 * 形如 `platform_admin` / `cross_class_admin` 的授权角色会被归一到 student，
 * 所以这里显式补一层，避免平台/跨班管理员被降权。
 */
export function effectiveRank(role: string): number {
  const r = (role || '').trim().toLowerCase();
  if (r === 'cross_class_admin') return 4;
  if (r === 'platform_admin' || r === 'super_admin' || r === 'site_admin' || r === 'college_admin') return 5;
  return roleRank(r);
}

/** 当前用户在指定工作区的有效等级（平台管理员恒为 6） */
export function accessRank(ctx: AuthContext, classCode: string): number {
  // 降权预览只对目标班生效：其余班级即使仍在 workspaces 里也不能参与判定
  if (ctx.viewAsApplied && ctx.viewAsApplied.slug !== classCode) return 0;
  if (ctx.platform) return 6;
  const ws = ctx.workspaces.find((w) => w.slug === classCode);
  return ws ? effectiveRank(ws.role) : 0;
}

/**
 * 路径即权限（drive.md §2）：space 决定判定规则。
 *  - admin（班务）：本班成员可读，班委及以上可写；
 *  - public（公共）：登录的本班成员可读，班委及以上可写；
 *  - personal（个人）：路径首段必须是本人 sno，只有本人可读写（平台管理员也一样）。
 */
export function resolveAccess(
  ctx: AuthContext,
  classCode: string,
  space: FileSpace,
  relPath: string,
): SpaceAccess {
  /**
   * 降权预览是**全局姿态**（见 auth/view-as.ts 与 jwt-auth.guard.ts）：
   * 选了「以某班某角色预览」后，不能再用平台/跨班身份碰其他班。
   * 守卫按 params/query 收口，但 file 的写接口多有 classCode 放在 body 里，
   * 必须在权限判定这一层再兜一次。
   */
  if (ctx.viewAsApplied && ctx.viewAsApplied.slug !== classCode) {
    throw new ForbiddenException({ code: 'view_as_scope', message: '降权预览只能操作目标班级' });
  }
  const ws = ctx.workspaces.find((w) => w.slug === classCode);
  const platform = ctx.platform;
  const isMember = Boolean(ws) || platform;
  const role = platform ? 'platform_admin' : (ws?.role ?? 'guest');
  if (!isMember) {
    throw new ForbiddenException({ code: 'no_workspace', message: '无权访问该班级文件' });
  }

  if (space === 'personal') {
    const first = relPath.split('/')[0] ?? '';
    if (first && first !== ctx.user.sno) {
      throw new ForbiddenException({ code: 'personal_forbidden', message: '只能访问自己的个人目录' });
    }
    // first === '' 表示个人空间根，由 service 收敛为本人目录
    return {
      isMember,
      platform,
      role,
      canRead: true,
      canReadContent: true,
      canWrite: true,
      canManageOthers: true,
    };
  }

  const rank = accessRank(ctx, classCode);
  const officer = rank >= roleRank('class_officer');
  /**
   * 公共空间：所有成员都能上传/新建（2026-12-06 定）。
   * 班务空间仍然只有班委能写 —— 那里放的是报销、评优这类正式材料。
   */
  const canWrite = space === 'public' ? true : officer;

  /**
   * 班务区的**默认**是「只看得到文件名」（2026-12-06 定）。
   *
   * 报销单、评优材料这些天生带隐私，默认就该收紧；要放开由班长在文件夹上
   * 显式选「公开」，那是一次明确的操作，而不是忘了设就漏出去。
   * 具体值仍由 file.acl.ts 里的文件夹策略覆盖，这里只是默认档。
   */
  const canReadContent = space === 'admin' ? officer : true;

  return {
    isMember,
    platform,
    role,
    canRead: true,
    canReadContent,
    canWrite,
    canManageOthers: officer,
  };
}

/** 看内容（下载/预览/版本）：班务区对同学关闭 */
export function requireReadContent(access: SpaceAccess, space: FileSpace): void {
  if (access.canReadContent) return;
  throw new ForbiddenException({
    code: 'content_forbidden',
    message:
      space === 'admin'
        ? '班务区的文件内容仅班委及以上可查看，如需材料请联系班委'
        : '无权查看该文件内容',
  });
}

export function requireWrite(access: SpaceAccess, space: FileSpace): void {
  if (access.canWrite) return;
  throw new ForbiddenException({
    code: 'insufficient_role',
    message: space === 'admin' ? '班务区需要班委及以上权限' : '需要班委及以上权限',
  });
}

const MIME_MAP: Record<string, string> = {
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json',
  xml: 'application/xml',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  gz: 'application/gzip',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  wav: 'audio/wav',
};

/** 扩展名猜 MIME；猜不出统一 octet-stream（内联白名单之外一律按下载处理） */
export function guessMime(name: string): string {
  const idx = name.lastIndexOf('.');
  if (idx === -1) return 'application/octet-stream';
  return MIME_MAP[name.slice(idx + 1).toLowerCase()] ?? 'application/octet-stream';
}

const INLINE_BLOCKED = new Set(['svg', 'html', 'htm', 'xhtml', 'xml', 'js', 'mjs', 'json']);

/** 是否允许内联展示（危险类型一律不内联，等价 drive §3.4 的黑名单） */
export function isInlineSafe(name: string): boolean {
  const idx = name.lastIndexOf('.');
  if (idx === -1) return false;
  const ext = name.slice(idx + 1).toLowerCase();
  if (INLINE_BLOCKED.has(ext)) return false;
  return (MIME_MAP[ext] ?? 'application/octet-stream').match(/^(image|video|audio|text)\//) !== null;
}
