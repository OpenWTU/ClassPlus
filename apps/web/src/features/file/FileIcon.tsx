import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  Presentation,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { fileKind, type FileItem } from './types';

const KIND_STYLE: Record<string, { icon: ReactNode; className: string }> = {
  dir: { icon: <Folder className="size-4" aria-hidden />, className: 'bg-brand-soft text-brand' },
  image: { icon: <FileImage className="size-4" aria-hidden />, className: 'bg-accent-soft text-accent' },
  video: { icon: <FileVideo className="size-4" aria-hidden />, className: 'bg-accent-soft text-accent' },
  audio: { icon: <FileAudio className="size-4" aria-hidden />, className: 'bg-accent-soft text-accent' },
  pdf: { icon: <FileText className="size-4" aria-hidden />, className: 'bg-danger-soft text-danger' },
  doc: { icon: <FileText className="size-4" aria-hidden />, className: 'bg-brand-soft text-brand' },
  sheet: { icon: <FileSpreadsheet className="size-4" aria-hidden />, className: 'bg-success-soft text-success' },
  slide: { icon: <Presentation className="size-4" aria-hidden />, className: 'bg-warning-soft text-warning' },
  archive: { icon: <FileArchive className="size-4" aria-hidden />, className: 'bg-warning-soft text-warning' },
  code: { icon: <FileCode2 className="size-4" aria-hidden />, className: 'bg-surface-2 text-fg-muted' },
  text: { icon: <FileText className="size-4" aria-hidden />, className: 'bg-surface-2 text-fg-muted' },
  other: { icon: <File className="size-4" aria-hidden />, className: 'bg-surface-2 text-fg-muted' },
};

/** 文件夹 / 文件类型图标（按 mime + 扩展名，见 types.ts 的 fileKind） */
export function FileIcon({ item, className }: { item: FileItem; className?: string }) {
  const style = KIND_STYLE[fileKind(item)] ?? KIND_STYLE.other;
  return (
    <span
      className={cn('flex size-8 shrink-0 items-center justify-center rounded-[8px]', style.className, className)}
      aria-hidden
    >
      {style.icon}
    </span>
  );
}
