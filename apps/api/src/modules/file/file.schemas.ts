import { z } from 'zod';
import { CLASS_CODE_RE, FILE_SPACES, initUploadSchema } from '@classplus/shared';

/** uploadId 只允许 [A-Za-z0-9_-]{16,64}，用于拼临时目录前必须先过这条正则 */
export const UPLOAD_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

const SHA256_RE = /^[a-f0-9]{64}$/i;

/** 定位一个文件/目录的最小参数组：classCode + space + path */
export const fileTargetSchema = z.object({
  classCode: z.string().trim().regex(CLASS_CODE_RE),
  space: z.enum(FILE_SPACES),
  path: z.string().min(1).max(512),
});

export type FileTarget = z.infer<typeof fileTargetSchema>;

/** 文件夹权限：path 允许为空串（表示空间根） */
export const aclTargetSchema = z.object({
  classCode: z.string().trim().regex(CLASS_CODE_RE),
  space: z.enum(FILE_SPACES),
  path: z.string().max(440).default(''),
});
export type AclTarget = z.infer<typeof aclTargetSchema>;

export const setAclSchema = aclTargetSchema.extend({
  mode: z.enum(['open', 'files-only', 'officer-only']),
});
export type SetAclInput = z.infer<typeof setAclSchema>;

/** GET /files —— personal 空间允许省略 path（表示自己的个人根） */
export const listQuerySchema = z.object({
  classCode: z.string().trim().regex(CLASS_CODE_RE),
  space: z.enum(FILE_SPACES).default('public'),
  path: z.string().max(512).optional(),
});

export type ListQuery = z.infer<typeof listQuerySchema>;

/** POST /files/upload/init —— 契约里的 initUploadSchema 基础上补 sha256/mime */
export const uploadInitSchema = initUploadSchema.extend({
  path: z.string().min(1).max(512),
  sha256: z.string().regex(SHA256_RE).optional(),
  mime: z.string().trim().max(128).optional(),
});

export type UploadInitInput = z.infer<typeof uploadInitSchema>;

export const uploadIdParamSchema = z.object({
  uploadId: z.string().regex(UPLOAD_ID_RE, 'uploadId 非法'),
});

export const chunkQuerySchema = z.object({
  index: z.coerce.number().int().min(0).max(1_000_000),
});

export const completeBodySchema = z.object({
  sha256: z.string().regex(SHA256_RE).optional(),
  mime: z.string().trim().max(128).optional(),
});

export const downloadQuerySchema = fileTargetSchema.extend({
  /** '1' 强制内联，'0' 强制下载，缺省按可显示性判断 */
  inline: z.enum(['0', '1']).optional(),
});

export const lockSchema = fileTargetSchema.extend({
  ttlMin: z.coerce.number().int().min(1).max(240).optional(),
});

const boolish = z
  .union([z.boolean(), z.enum(['0', '1', 'true', 'false'])])
  .transform((v) => v === true || v === '1' || v === 'true');

export const unlockSchema = fileTargetSchema.extend({
  force: boolish.optional(),
});
