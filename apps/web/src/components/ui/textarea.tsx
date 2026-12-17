import type { TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export function Textarea({ className, invalid, rows = 3, ...rest }: TextareaProps) {
  return (
    <textarea
      rows={rows}
      aria-invalid={invalid || undefined}
      className={cn(
        'w-full resize-y rounded-[10px] border border-border bg-surface px-3 py-2 text-sm text-fg',
        'placeholder:text-fg-subtle',
        'transition-colors duration-150 hover:border-border-strong',
        'focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25',
        'disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-fg-subtle',
        invalid && 'border-danger focus-visible:border-danger focus-visible:ring-danger/25',
        className,
      )}
      {...rest}
    />
  );
}
