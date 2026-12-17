/**
 * 文件模块的前端类型与工具。
 *
 * 形状对齐 apps/api/src/modules/file/file.service.ts：
 *  - ListResult = {classCode, space, path, items}（**注意不是分页对象**，目录一次性给全）
 *  - FileItem.id 为 null 表示这是后端合成的中间层目录（没有真实 FileObject 行）
 *  - 上传三件套：init → PUT chunk（binary body）→ complete
 *  - 对象存储没配好时所有 files 接口都返回 503 {code:'storage_unavailable'}
 */

export const FILE_SPACES = ['admin', 'public', 'personal'] as const;
export type FileSpace = (typeof FILE_SPACES)[number];

export interface FileItem {
  id: string | null;
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mime: string | null;
  updatedAt: string | null;
  lockedBy: string | null;
  /** 条目所有者学号（合成目录为 null） */
  ownerSno?: string | null;
  /** 服务端按当前用户/子树归属算出的可删除判定；缺失时按旧的全局权限兜底 */
  canDelete?: boolean;
  /** 当前版本号；>1 表示这个路径被重复上传过，旧版可回溯 */
  currentVer: number;
}

export interface FileListResult {
  classCode: string;
  space: FileSpace;
  path: string;
  items: FileItem[];
  /**
   * 能否看内容（下载/预览/版本）。
   * 班务区对同学为 false：文件名可见，内容不可见。
   */
  canReadContent?: boolean;
}

/** 单条历史版本（`GET /files/versions` 的 items 元素） */
export interface FileVersionItem {
  version: number;
  size: number;
  sha256: string | null;
  createdBy: string | null;
  createdAt: string | null;
}

/**
 * 版本历史（`GET /files/versions?classCode&space&path`）。
 *
 * 同一个路径重复上传不会覆盖，而是把 `currentVer` 加一留档——
 * 所以这里能回答「这份文件改过几次、每次是谁传的、什么时候」。
 */
export interface FileVersionsResult {
  id: string;
  currentVer: number;
  items: FileVersionItem[];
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

export interface CompleteUploadResult {
  id: string;
  path: string;
  size: number;
  sha256: string;
  version: number;
}

export const SPACE_LABEL: Record<FileSpace, string> = {
  admin: '班务',
  public: '公共',
  personal: '个人',
};

export const SPACE_HINT: Record<FileSpace, string> = {
  admin: '仅班委及以上可写',
  public: '全班可读，成员可上传，仅本人文件可删',
  personal: '只有你自己能看到',
};

/** 分片大小：后端允许 256KiB–16MiB，默认 4MiB（与契约一致） */
export const CHUNK_SIZE = 4 * 1024 * 1024;

/** 目录与文件路径拼接（空段自动忽略，不产生重复斜杠） */
export function joinPath(...parts: (string | null | undefined)[]): string {
  return parts
    .map((part) => (part ?? '').trim())
    .filter(Boolean)
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
}

/** 面包屑分段：'a/b/c' → ['a','b','c'] */
export function splitPath(path: string): string[] {
  // 不再 trim 每段：后端 normalizeRelPath 只 trim 整条路径，不 trim 段内首尾空格；
  // 面包屑若改写带空格的目录名，导航就会指向不存在的路径
  return path.split('/').filter(Boolean);
}

/** 上一级目录；根目录返回 '' */
export function parentPath(path: string): string {
  const segs = splitPath(path);
  segs.pop();
  return segs.join('/');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

/** 2026-12-01T09:30:00.000Z → 2026-12-01 09:30 */
export function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}`;
}

/** 按 mime / 扩展名归类，决定列表图标 */
export type FileKind = 'dir' | 'image' | 'video' | 'audio' | 'pdf' | 'doc' | 'sheet' | 'slide' | 'archive' | 'code' | 'text' | 'other';

export function fileKind(item: FileItem): FileKind {
  if (item.isDir) return 'dir';
  const mime = (item.mime ?? '').toLowerCase();
  const ext = item.name.slice(item.name.lastIndexOf('.') + 1).toLowerCase();

  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (['doc', 'docx', 'rtf', 'odt'].includes(ext) || mime.includes('word')) return 'doc';
  if (['xls', 'xlsx', 'csv', 'ods'].includes(ext) || mime.includes('sheet') || mime.includes('excel')) return 'sheet';
  if (['ppt', 'pptx', 'odp'].includes(ext) || mime.includes('presentation')) return 'slide';
  if (['zip', 'rar', '7z', 'gz', 'tar', 'bz2', 'xz'].includes(ext) || mime.includes('zip') || mime.includes('compressed')) return 'archive';
  if (
    ['js', 'ts', 'tsx', 'jsx', 'json', 'py', 'java', 'c', 'cpp', 'h', 'go', 'rs', 'sql', 'sh', 'yml', 'yaml', 'html', 'css'].includes(ext)
  )
    return 'code';
  if (mime.startsWith('text/') || ['txt', 'md', 'log', 'ini', 'conf'].includes(ext)) return 'text';
  return 'other';
}
