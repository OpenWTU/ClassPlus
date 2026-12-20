import { Moon, Palette, Smartphone, Sun } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { useTheme, type ThemeMode } from '@/lib/theme';

const THEME_OPTIONS: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Smartphone },
];

export function AppearanceCard() {
  const { mode, resolved, setMode } = useTheme();

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          <Palette className="size-4 text-fg-subtle" aria-hidden />
          外观
        </CardTitle>
        <Badge tone="neutral">{resolved === 'dark' ? '深色' : '浅色'}</Badge>
      </CardHeader>

      <button
        type="button"
        role="switch"
        aria-checked={resolved === 'dark'}
        onClick={() => setMode(resolved === 'dark' ? 'light' : 'dark')}
        className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-[10px] border border-border bg-surface px-3 py-2 text-left transition-colors hover:bg-surface-hover"
      >
        <span className="flex items-center gap-2">
          {resolved === 'dark' ? (
            <Moon className="size-4 text-brand" aria-hidden />
          ) : (
            <Sun className="size-4 text-warning" aria-hidden />
          )}
          <span className="text-[13px] font-medium text-fg">暗色模式</span>
        </span>
        <span
          className={cn(
            'relative h-6 w-11 shrink-0 rounded-full transition-colors',
            resolved === 'dark' ? 'bg-brand' : 'bg-surface-2 border border-border',
          )}
          aria-hidden
        >
          <span
            className={cn(
              'absolute top-0.5 size-5 rounded-full bg-surface shadow-card transition-all',
              resolved === 'dark' ? 'left-[1.375rem]' : 'left-0.5',
            )}
          />
        </span>
      </button>

      <div className="mt-2 grid grid-cols-3 gap-1.5">
        {THEME_OPTIONS.map((option) => {
          const Icon = option.icon;
          const active = mode === option.value;
          return (
            <Button
              key={option.value}
              variant={active ? 'soft' : 'outline'}
              size="sm"
              className="min-h-[44px] flex-col gap-0.5 py-1.5"
              onClick={() => setMode(option.value)}
              aria-pressed={active}
            >
              <Icon className="size-3.5" aria-hidden />
              <span className="text-[11px]">{option.label}</span>
            </Button>
          );
        })}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-fg-subtle">
        偏好保存在本机（localStorage），与账号无关；「跟随系统」会随系统深色设置自动切换。
      </p>
    </Card>
  );
}
