import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * 合并 className：clsx 处理条件，tailwind-merge 处理同名工具类冲突
 * （后写的 winner，例如 `cn('px-2', 'px-4')` → `px-4`）。
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
