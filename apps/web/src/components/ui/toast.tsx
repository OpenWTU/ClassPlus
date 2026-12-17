import { CircleAlert, CircleCheck, CircleX, Info, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';

export type ToastTone = 'default' | 'success' | 'error' | 'warning' | 'info';

export interface ToastOptions {
  title?: ReactNode;
  description?: ReactNode;
  tone?: ToastTone;
  /** 毫秒，默认 4000（error 默认 6000） */
  duration?: number;
}

interface ToastRecord extends ToastOptions {
  id: string;
}

export interface ToastApi {
  toast: (options: ToastOptions | string) => string;
  success: (title: ReactNode, description?: ReactNode) => string;
  error: (title: ReactNode, description?: ReactNode) => string;
  warning: (title: ReactNode, description?: ReactNode) => string;
  info: (title: ReactNode, description?: ReactNode) => string;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const TONE_STYLE: Record<ToastTone, string> = {
  default: 'border-border',
  success: 'border-success/40',
  error: 'border-danger/40',
  warning: 'border-warning/40',
  info: 'border-accent/40',
};

const TONE_ICON: Record<ToastTone, ReactNode> = {
  default: null,
  success: <CircleCheck className="size-4 text-success" aria-hidden />,
  error: <CircleX className="size-4 text-danger" aria-hidden />,
  warning: <CircleAlert className="size-4 text-warning" aria-hidden />,
  info: <Info className="size-4 text-accent" aria-hidden />,
};

let seq = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastRecord[]>([]);
  const timers = useRef(new Map<string, number>());

  const dismiss = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (options: ToastOptions): string => {
      seq += 1;
      const id = `toast-${seq}`;
      const record: ToastRecord = { id, ...options };
      setItems((prev) => [...prev.slice(-3), record]); // 最多同时 4 条
      const duration = options.duration ?? (options.tone === 'error' ? 6000 : 4000);
      if (duration > 0) {
        const timer = window.setTimeout(() => dismiss(id), duration);
        timers.current.set(id, timer);
      }
      return id;
    },
    [dismiss],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      map.forEach((timer) => window.clearTimeout(timer));
      map.clear();
    };
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      toast: (options) => push(typeof options === 'string' ? { title: options } : options),
      success: (title, description) => push({ title, description, tone: 'success' }),
      error: (title, description) => push({ title, description, tone: 'error' }),
      warning: (title, description) => push({ title, description, tone: 'warning' }),
      info: (title, description) => push({ title, description, tone: 'info' }),
      dismiss,
    }),
    [push, dismiss],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {typeof document !== 'undefined'
        ? createPortal(
            <div
              aria-live="polite"
              aria-atomic="false"
              className="pointer-events-none fixed inset-x-3 top-3 z-[100] flex flex-col items-stretch gap-2 sm:inset-x-auto sm:right-4 sm:top-4 sm:w-[22rem]"
            >
              {items.map((item) => (
                <div
                  key={item.id}
                  role="status"
                  className={cn(
                    'pointer-events-auto flex animate-toast-in items-start gap-2.5 rounded-card border bg-surface px-3 py-2.5 shadow-pop',
                    TONE_STYLE[item.tone ?? 'default'],
                  )}
                >
                  {TONE_ICON[item.tone ?? 'default']}
                  <div className="min-w-0 flex-1">
                    {item.title ? (
                      <p className="text-[13px] font-medium leading-snug text-fg">{item.title}</p>
                    ) : null}
                    {item.description ? (
                      <p className="mt-0.5 break-words text-[12px] leading-relaxed text-fg-muted">
                        {item.description}
                      </p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    onClick={() => dismiss(item.id)}
                    className="-mr-1 shrink-0 rounded-[6px] p-1 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
                    aria-label="关闭提示"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>,
            document.body,
          )
        : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast 必须在 <ToastProvider> 内使用');
  return ctx;
}
