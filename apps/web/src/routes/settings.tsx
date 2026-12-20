import { useState } from 'react';
import { Building2, Check, KeyRound, LogOut, UserRound } from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import { ChangePasswordDialog } from '@/components/ChangePasswordDialog';
import { MyCodeCard } from '@/features/checkin/MyCodeCard';
import { AboutDiagnosticsCard } from '@/features/settings/AboutDiagnosticsCard';
import { AppearanceCard } from '@/features/settings/AppearanceCard';
import { PushSettingsCard } from '@/features/settings/PushSettingsCard';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/cn';

const ROLE_LABEL: Record<string, string> = {
  class_admin: '班长',
  class_officer: '班委',
  student: '同学',
  guest: '访客',
  platform_admin: '平台管理员',
  cross_class_admin: '跨班管理员',
};

const STATUS_LABEL: Record<string, string> = {
  active: '正常',
  suspended: '已暂停',
  left: '已离班',
};

/** 受保护路由：设置 `/settings`（移动端底部 Tab 的「我的」） */
export function SettingsPage() {
  const { user, workspaces, currentWorkspace, setWorkspace, platform, logout } = useAuth();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [reloginOpen, setReloginOpen] = useState(false);

  return (
    <div className="space-y-4">
      <PageHeader
        compact
        title="设置"
        description="账号、密码、工作区与外观偏好；修改密码后需要重新登录。"
      />

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="space-y-4">
          {/* 我的签到码：学生出示、班委扫（30 秒自动轮换） */}
          <MyCodeCard />

          {/* ---------------------------- 账号 ---------------------------- */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                <UserRound className="size-4 text-fg-subtle" aria-hidden />
                账号信息
              </CardTitle>
              <Badge tone={user?.status === 'active' ? 'success' : 'warning'} dot>
                {STATUS_LABEL[user?.status ?? ''] ?? user?.status ?? '—'}
              </Badge>
            </CardHeader>

            <div className="flex items-center gap-3">
              <Avatar name={user?.name ?? '?'} size="md" />
              <div className="min-w-0">
                <p className="truncate text-[15px] font-semibold text-fg">{user?.name ?? '—'}</p>
                <p className="font-mono text-[12px] text-fg-subtle">{user?.sno ?? '—'}</p>
              </div>
              {user?.mustChangePassword ? (
                <Badge tone="warning" className="ml-auto shrink-0">
                  需修改初始密码
                </Badge>
              ) : null}
            </div>

            <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[13px]">
              <dt className="text-fg-subtle">当前身份</dt>
              <dd className="text-fg">
                {currentWorkspace ? ROLE_LABEL[currentWorkspace.role] ?? currentWorkspace.role : '—'}
                {platform ? ' · 平台管理员' : ''}
              </dd>
              <dt className="text-fg-subtle">职务</dt>
              <dd className="text-fg">{currentWorkspace?.duty ?? '未设置'}</dd>
              <dt className="text-fg-subtle">可管理班务</dt>
              <dd className="text-fg">{currentWorkspace?.canManage ? '是' : '否'}</dd>
            </dl>

            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() => setPasswordOpen(true)}
                leftIcon={<KeyRound className="size-4" />}
              >
                修改密码
              </Button>
              <Button variant="ghost" onClick={() => void logout()} leftIcon={<LogOut className="size-4" />}>
                退出登录
              </Button>
            </div>
          </Card>

          {/* --------------------------- 工作区 --------------------------- */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                <Building2 className="size-4 text-fg-subtle" aria-hidden />
                我的工作区
              </CardTitle>
              <Badge tone="outline">{workspaces.length} 个</Badge>
            </CardHeader>

            {workspaces.length === 0 ? (
              <p className="text-[13px] text-fg-muted">还没有加入任何班级。请联系班长把你加入花名册。</p>
            ) : (
              <ul className="space-y-1.5">
                {workspaces.map((ws) => {
                  const active = ws.slug === currentWorkspace?.slug;
                  return (
                    <li key={ws.slug}>
                      <button
                        type="button"
                        onClick={() => setWorkspace(ws.slug)}
                        className={cn(
                          'flex min-h-[44px] w-full items-center gap-2.5 rounded-[10px] border px-2.5 py-2 text-left transition-colors',
                          active
                            ? 'border-brand/40 bg-brand-soft'
                            : 'border-border bg-surface hover:bg-surface-hover',
                        )}
                      >
                        <span
                          className={cn(
                            'flex size-8 shrink-0 items-center justify-center rounded-[8px]',
                            active ? 'bg-brand text-brand-fg' : 'bg-surface-2 text-fg-muted',
                          )}
                          aria-hidden
                        >
                          {active ? <Check className="size-4" /> : <Building2 className="size-4" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={cn('block truncate text-[13px] font-medium', active ? 'text-brand' : 'text-fg')}>
                            {ws.name}
                          </span>
                          <span className="block truncate font-mono text-[11px] text-fg-subtle">{ws.code}</span>
                        </span>
                        <Badge tone={ws.canManage ? 'brand' : 'neutral'} className="shrink-0">
                          {ROLE_LABEL[ws.role] ?? ws.role}
                        </Badge>
                        {active ? <span className="shrink-0 text-[11px] text-brand">当前</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          <PushSettingsCard />
          <AppearanceCard />
          <AboutDiagnosticsCard />
        </div>
      </div>

      {/* 修改密码：复用基座组件 */}
      <ChangePasswordDialog
        open={passwordOpen}
        onOpenChange={setPasswordOpen}
        onSuccess={() => setReloginOpen(true)}
      />

      {/* 改密后提示重新登录 */}
      <Dialog
        open={reloginOpen}
        onOpenChange={setReloginOpen}
        title="密码已更新"
        description="请使用新密码重新登录，以免在其它设备上留下旧会话。"
        footer={
          <>
            <Button variant="ghost" onClick={() => setReloginOpen(false)}>
              稍后
            </Button>
            <Button
              onClick={() => {
                setReloginOpen(false);
                void logout();
              }}
              leftIcon={<LogOut className="size-4" />}
            >
              立即重新登录
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-muted">
          下次登录请使用刚设置的新密码；如果忘记了，需要联系班长在后台重置。
        </p>
      </Dialog>
    </div>
  );
}
