import type { InputHTMLAttributes, LabelHTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** 校验失败态（红框 + aria-invalid） */
  invalid?: boolean;
  /** 左侧图标 / 前缀 */
  leftSlot?: ReactNode;
}

export function Input({ className, invalid, leftSlot, ...rest }: InputProps) {
  const input = (
    <input
      aria-invalid={invalid || undefined}
      className={cn(
        'h-9 w-full rounded-[10px] border border-border bg-surface px-3 text-sm text-fg',
        'placeholder:text-fg-subtle',
        'transition-colors duration-150',
        'hover:border-border-strong',
        'focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25',
        'disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-fg-subtle',
        invalid && 'border-danger focus-visible:border-danger focus-visible:ring-danger/25',
        leftSlot && 'pl-9',
        className,
      )}
      {...rest}
    />
  );
  if (!leftSlot) return input;
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle">
        {leftSlot}
      </span>
      {input}
    </div>
  );
}

export function Label({ className, children, ...rest }: LabelHTMLAttributes<HTMLLabelElement>) {
  return (
    <label className={cn('block text-[13px] font-medium text-fg', className)} {...rest}>
      {children}
    </label>
  );
}

export interface FieldProps {
  label?: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  className?: string;
  children: ReactNode;
}

/** 表单行：label + 控件 + 提示/错误，业务表单统一用它排版 */
export function Field({ label, htmlFor, hint, error, required, className, children }: FieldProps) {
  return (
    <div className={cn('space-y-1.5', className)}>
      {label ? (
        <Label htmlFor={htmlFor}>
          {label}
          {required ? <span className="ml-0.5 text-danger">*</span> : null}
        </Label>
      ) : null}
      {children}
      {error ? (
        <p className="text-[12px] text-danger">{error}</p>
      ) : hint ? (
        <p className="text-[12px] text-fg-subtle">{hint}</p>
      ) : null}
    </div>
  );
}
