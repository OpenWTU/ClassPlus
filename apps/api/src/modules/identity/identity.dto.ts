/**
 * identity 域的入参校验（zod）。
 *
 * 原则：能复用 `@classplus/shared` 的 schema 就复用（分页口径统一），
 * 身份域专属的字段扩展与新增 input 只在本模块内定义，不污染 shared。
 */
import { z } from 'zod';
import { CLASS_CODE_RE, SNO_RE, paginationSchema } from '@classplus/shared';
import type { ExternalMemberRole, IdentityRole } from '@classplus/shared';

/** 建人时下发的默认口令（与 ETL/旧站口径一致，首次登录强制修改） */
export const DEFAULT_INVITE_PASSWORD = 'Example@2026';

/** 与 prisma schema 的 enum 保持字面量一致（生成类型的联合与之一一对应） */
export const GENDERS = ['unknown', 'male', 'female', 'other'] as const;
export const PERSON_STATUSES = ['active', 'suspended', 'left'] as const;

/** 对外角色名 → identity 落库值（shared 只给了反方向，正方向在本模块补） */
export const EXTERNAL_TO_IDENTITY: Record<ExternalMemberRole, IdentityRole> = {
  class_admin: 'admin',
  class_officer: 'officer',
  student: 'member',
  guest: 'guest',
};

const classCodeField = z.string().regex(CLASS_CODE_RE, '班级编码格式不正确');
const snoField = z.string().regex(SNO_RE, '学号格式不正确');

/** 成员角色入参：对外名（class_admin/…）+ legacy 别名（admin/committee/student）都收，由 normalizeRole 归一 */
const memberRoleField = z.string().trim().max(24);

export const snoParamSchema = snoField;

export const personListQuerySchema = paginationSchema.extend({
  classCode: classCodeField.optional(),
});
export type PersonListQuery = z.infer<typeof personListQuerySchema>;

export const createPersonSchema = z.object({
  sno: snoField,
  name: z.string().trim().min(1, '姓名不能为空').max(64),
  gender: z.enum(GENDERS).default('unknown'),
  phone: z.string().trim().max(20).optional(),
  classCode: classCodeField,
  role: memberRoleField.optional(),
  duty: z.string().trim().max(32).optional(),
});
export type CreatePersonInput = z.infer<typeof createPersonSchema>;

export const updatePersonSchema = z
  .object({
    name: z.string().trim().min(1, '姓名不能为空').max(64).optional(),
    gender: z.enum(GENDERS).optional(),
    phone: z.string().trim().max(20).nullable().optional(),
    status: z.enum(PERSON_STATUSES).optional(),
    role: memberRoleField.optional(),
    duty: z.string().trim().max(32).nullable().optional(),
    /** role/duty 的落点班级；省略时取当前操作者唯一可管理的班 */
    classCode: classCodeField.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: '至少提供一个待更新字段' });
export type UpdatePersonInput = z.infer<typeof updatePersonSchema>;

export const auditQuerySchema = paginationSchema.extend({
  targetType: z.string().trim().max(32).optional(),
  targetId: z.string().trim().max(64).optional(),
  action: z.string().trim().max(64).optional(),
  actorSno: snoField.optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export const statsQuerySchema = z.object({
  classCode: classCodeField.optional(),
});
export type StatsQuery = z.infer<typeof statsQuerySchema>;
