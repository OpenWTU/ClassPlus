import { BadRequestException } from '@nestjs/common';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { FileSpace } from '@classplus/shared';
import { assertUploadId } from './file.policy';

/** 单文件上限 2 GiB（对齐 drive MAX_DOC_SIZE） */
export const MAX_OBJECT_BYTES = 2 * 1024 * 1024 * 1024;
export const MIN_CHUNK = 256 * 1024;
export const MAX_CHUNK = 16 * 1024 * 1024;
/** 单片硬上限（控制器读原始 body 时复用） */
export const MAX_CHUNK_BYTES = MAX_CHUNK;
/** 上传会话 TTL：24h 未 complete 视为过期 */
export const SESSION_TTL_MS = 24 * 3600 * 1000;
/** 编辑锁默认 TTL：30 分钟（drive §2 是 30min TTL / 30s 心跳） */
export const LOCK_TTL_MS = 30 * 60 * 1000;

export const UPLOAD_ROOT = path.join(os.tmpdir(), 'classplus-uploads');

/**
 * 文档类扩展名：这些走「本地 + 云盘」双备，而不是只留云盘。
 * 覆盖 Office 三件套、WPS 三件套、纯文本与 PDF、以及文档转换常见格式。
 */
const DOCUMENT_EXTS = new Set([
  'doc', 'docx', 'xls', 'xlsx', 'xlsm', 'ppt', 'pptx', 'pptm',
  'txt', 'pdf', 'csv', 'md', 'rtf',
  'odt', 'ods', 'odp', 'wps', 'et', 'dps',
  'pages', 'numbers', 'key',
]);

export function isDocumentLike(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return false;
  return DOCUMENT_EXTS.has(fileName.slice(dot + 1).toLowerCase());
}

export interface FileItem {
  id: string | null;
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mime: string | null;
  updatedAt: string | null;
  lockedBy: string | null;
  /** 条目所有者学号（后端合成目录为 null），前端据此展示/门控 */
  ownerSno: string | null;
  /** 服务端按当前用户与子树归属算出的可删除判定，前端只用它门控按钮 */
  canDelete: boolean;
  /** 当前版本号。>1 说明存在历史版本记录 */
  currentVer: number;
}

export interface ListResult {
  classCode: string;
  space: FileSpace;
  path: string;
  items: FileItem[];
  /** 当前用户能否看这些文件的内容（下载/预览/版本） */
  canReadContent: boolean;
}

export interface InitUploadResult {
  uploadId: string;
  chunkSize: number;
  total: number;
  received: number[];
  classCode: string;
  space: FileSpace;
  path: string;
}

export interface CompleteResult {
  id: string;
  path: string;
  size: number;
  sha256: string;
  version: number;
}

export function uploadDirOf(uploadId: string): string {
  const safe = assertUploadId(uploadId);
  return path.join(UPLOAD_ROOT, safe);
}

export function chunkPathOf(uploadId: string, index: number): string {
  if (!Number.isInteger(index) || index < 0) {
    throw new BadRequestException({ code: 'bad_index', message: '分片序号非法' });
  }
  return path.join(uploadDirOf(uploadId), String(index));
}

export function chunkCountOf(totalSize: number, chunkSize: number): number {
  return Math.max(1, Math.ceil(totalSize / chunkSize));
}

export async function receivedChunkIndices(uploadId: string): Promise<number[]> {
  try {
    const names = await fsp.readdir(uploadDirOf(uploadId));
    return names
      .filter((n) => /^\d{1,7}$/.test(n))
      .map((n) => Number(n))
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}
