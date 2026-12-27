import { CircleAlert, CircleCheck, CircleX, Info, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { caps } from '@/lib/capability';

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
  default: 'border-border bg-surface',
  success: 'border-success/50 bg-surface',
  error: 'border-danger/50 bg-surface',
  warning: 'border-warning/50 bg-surface',
  info: 'border-accent/50 bg-surface',
};

const TONE_ICON: Record<ToastTone, ReactNode> = {
  default: null,
  success: <CircleCheck className="size-4 text-success" aria-hidden />,
  error: <CircleX className="size-4 text-danger" aria-hidden />,
  warning: <CircleAlert className="size-4 text-warning" aria-hidden />,
  info: <Info className="size-4 text-accent" aria-hidden />,
};

let seq = 0;

/** 把 toast 的 title/description 转成可交给原生浮层的一句话（字符串/数字） */
function toastText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(toastText).join('');
  return '';
}

function feedbackKind(tone: ToastTone): 'success' | 'info' | 'warning' | 'error' {
  if (tone === 'success' || tone === 'error' || tone === 'warning') return tone;
  return 'info';
}

/** 原生桥不可用（浏览器/旧 APK）时的振动兜底 */
function vibrateFallback(kind: 'success' | 'info' | 'warning' | 'error'): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(
      kind === 'success'
        ? [38, 55, 38]
        : kind === 'warning'
          ? [90]
          : kind === 'error'
            ? [70, 50, 70]
            : [30],
    );
  } catch {
    /* 忽略浏览器限制 */
  }
}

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
      // 所有消息统一走原生反馈：原生扫码页开着时页内浮层+振动；否则原生振动，
      // 网页浮窗仍由下面的 ToastProvider 渲染（覆盖浏览器与旧壳）。
      const message = [toastText(options.title), toastText(options.description)]
        .filter(Boolean)
        .join(' · ')
        .slice(0, 120);
      if (message) {
        const kind = feedbackKind(options.tone ?? 'default');
        let handled = false;
        try {
          handled = caps.qr.feedback(kind, message);
        } catch {
          handled = false;
        }
        if (!handled) vibrateFallback(kind);
      }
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
              className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+12px)] z-[130] flex flex-col items-center gap-2 px-4"
            >
              {items.map((item) => (
                <div
                  key={item.id}
                  role="status"
                  className={cn(
                    'pointer-events-auto flex w-full max-w-[min(92vw,28rem)] animate-toast-in items-start gap-2.5 rounded-2xl border px-4 py-3 shadow-pop',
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
