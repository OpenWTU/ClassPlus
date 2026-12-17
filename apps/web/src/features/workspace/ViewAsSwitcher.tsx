import { Eye, ShieldCheck } from 'lucide-react';
import { Select } from '@/components/ui/select';
import { useAuth } from '@/lib/auth';

/**
 * 身份切换（只能降不能升）。
 *
 * 班委需要一个「以同学身份看一遍」的能力：检查学生端到底看到什么、
 * 按钮该亮的亮不该看到的有没有漏。没有这个每次都得借别人账号。
 *
 * 可切档位由该工作区的**真实**角色决定（`realRole`）：
 *   class_admin        → 班长 / 同学
 *   class_officer      → 班委 / 同学
 *   platform_admin     → 平台管理员 / 访客（只读）
 *   cross_class_admin  → 跨班管理员 / 访客（只读）
 * 普通同学没有可降的档位，组件不渲染。
 */
const LADDER: Record<string, { role: string; label: string }[]> = {
  super_admin: [
    { role: 'super_admin', label: '超级管理员' },
    { role: 'guest', label: '访客（只读）' },
  ],
  platform_admin: [
    { role: 'platform_admin', label: '平台管理员' },
    { role: 'guest', label: '访客（只读）' },
  ],
  cross_class_admin: [
    { role: 'cross_class_admin', label: '跨班管理员' },
    { role: 'guest', label: '访客（只读）' },
  ],
  class_admin: [
    { role: 'class_admin', label: '班长' },
    { role: 'student', label: '同学' },
  ],
  class_officer: [
    { role: 'class_officer', label: '班委' },
    { role: 'student', label: '同学' },
  ],
};

export function ViewAsSwitcher() {
  const { currentWorkspace, viewAs, setViewAs } = useAuth();
  if (!currentWorkspace) return null;

  const realRole = (currentWorkspace.realRole ?? currentWorkspace.role) as string;
  const ladder = LADDER[realRole];
  // 普通同学 / 访客没有可降的档位
  if (!ladder || ladder.length <= 1) return null;

  const prefix = `${currentWorkspace.slug}:`;
  const active = viewAs?.startsWith(prefix) ? viewAs.slice(prefix.length) : realRole;
  const isDowngraded = active !== realRole;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[12px] text-fg-muted">
          <Eye className="size-3.5" aria-hidden />
          以什么身份查看
        </span>
        {isDowngraded ? (
          <span className="rounded-full bg-warning/12 px-2 py-0.5 text-[10px] font-medium text-warning">
            已降权
          </span>
        ) : (
          <span className="flex items-center gap-1 text-[10px] text-fg-subtle">
            <ShieldCheck className="size-3" aria-hidden />
            真实身份
          </span>
        )}
      </div>
      <Select
        aria-label="切换查看身份"
        value={active}
        options={ladder.map((item) => ({ value: item.role, label: item.label }))}
        onChange={(event) => {
          const next = event.target.value;
          setViewAs(next === realRole ? null : `${currentWorkspace.slug}:${next}`);
        }}
      />
      {isDowngraded ? (
        <p className="text-[11px] leading-relaxed text-fg-subtle">
          现在看到的是「{ladder.find((x) => x.role === active)?.label}」的视角，写操作会按这个身份被拒。
        </p>
      ) : null}
    </div>
  );
}
