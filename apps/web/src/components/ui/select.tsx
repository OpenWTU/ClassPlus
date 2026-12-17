import { ChevronDown } from 'lucide-react';
import type { SelectHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  options?: SelectOption[];
  invalid?: boolean;
  /** 占位项（value 为空、不可选），用于"请选择" */
  placeholder?: string;
}

export function Select({
  className,
  options,
  invalid,
  placeholder,
  children,
  ...rest
}: SelectProps) {
  return (
    <div className="relative">
      <select
        aria-invalid={invalid || undefined}
        className={cn(
          'h-9 w-full appearance-none rounded-[10px] border border-border bg-surface pl-3 pr-9 text-sm text-fg',
          'transition-colors duration-150 hover:border-border-strong',
          'focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25',
          'disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-fg-subtle',
          invalid && 'border-danger focus-visible:border-danger focus-visible:ring-danger/25',
          className,
        )}
        {...rest}
      >
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options?.map((opt) => (
          <option key={opt.value} value={opt.value} disabled={opt.disabled}>
            {opt.label}
          </option>
        ))}
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle"
        aria-hidden
      />
    </div>
  );
}
