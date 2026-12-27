/**
 * 扫码结果浮窗：固定在视口顶部居中，位于弹窗/Toast 之上。
 * 原生扫码页打开时由原生 Activity 自己显示浮层，这里作为页面侧兜底与个人扫码反馈。
 */
import { CheckCircle2, CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { subscribeScanFeedback, type ScanFeedbackEvent, type ScanFeedbackKind } from './scanFeedback';

const TONE: Record<ScanFeedbackKind, { className: string; Icon: typeof CheckCircle2 }> = {
  success: {
    className: 'border-emerald-300/60 bg-emerald-600 text-white',
    Icon: CheckCircle2,
  },
  info: {
    className: 'border-sky-300/60 bg-sky-600 text-white',
    Icon: Info,
  },
  warning: {
    className: 'border-amber-300/60 bg-amber-500 text-amber-950',
    Icon: TriangleAlert,
  },
  error: {
    className: 'border-red-300/60 bg-red-600 text-white',
    Icon: CircleAlert,
  },
};

export function ScanFeedbackOverlay() {
  const [event, setEvent] = useState<ScanFeedbackEvent | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const off = subscribeScanFeedback((next) => {
      setEvent(next);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setEvent(null);
      }, 1800);
    });
    return () => {
      off();
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  if (!event) return null;
  const tone = TONE[event.kind];
  const Icon = tone.Icon;

  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-4 z-[140] flex justify-center px-4"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 0 }}
      aria-live="assertive"
      aria-atomic="true"
    >
      <div
        key={event.id}
        role="status"
        className={cn(
          'flex max-w-[min(92vw,28rem)] animate-toast-in items-center gap-2.5 rounded-full border px-5 py-3 text-[14px] font-semibold shadow-pop',
          tone.className,
        )}
      >
        <Icon className="size-5 shrink-0" aria-hidden />
        <span className="min-w-0 break-words leading-snug">{event.message}</span>
      </div>
    </div>
  );
}
