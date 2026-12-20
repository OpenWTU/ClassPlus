import { Building2, Check, KeyRound, LogOut, UserRound } from 'lucide-react';
import { useState } from 'react';
import { ChangePasswordDialog } from '@/components/ChangePasswordDialog';
import { PageHeader } from '@/components/PageHeader';
import {
  Avatar,
  Badge,
  Button,
  Dialog,
  PageContainer,
  SectionBlock,
} from '@/components/ui';
import { MyCodeCard } from '@/features/checkin/MyCodeCard';
import { AboutDiagnosticsCard } from '@/features/settings/AboutDiagnosticsCard';
import { AppearanceCard } from '@/features/settings/AppearanceCard';
import { PushSettingsCard } from '@/features/settings/PushSettingsCard';
import { SessionsCard } from '@/features/settings/SessionsCard';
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

/** 受保护路由：设置 `/settings`（全端响应式重构版 + 补齐活跃会话管理） */
export function SettingsPage() {
  const { user, workspaces, currentWorkspace, setWorkspace, platform, logout } = useAuth();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [reloginOpen, setReloginOpen] = useState(false);

  return (
    <PageContainer>
      <PageHeader
        title="设置"
        description="管理个人签到码、账号安全、多端登录会话、工作区与外观偏好"
      />

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:items-start">
        <div className="min-w-0 space-y-4">
          <MyCodeCard />

          <SectionBlock
            title={
              <span className="inline-flex items-center gap-1.5">
                <UserRound className="size-4 text-brand" aria-hidden />
                账号信息
              </span>
            }
            badge={
              <Badge tone={user?.status === 'active' ? 'success' : 'warning'} dot>
                {STATUS_LABEL[user?.status ?? ''] ?? user?.status ?? '—'}
              </Badge>
            }
            actions={
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setPasswordOpen(true)}
                  leftIcon={<KeyRound className="size-3.5" />}
                >
                  修改密码
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void logout()}
                  leftIcon={<LogOut className="size-3.5" />}
                >
                  退出登录
                </Button>
              </div>
            }
          >
            <div className="flex flex-wrap items-center gap-3">
              <Avatar name={user?.name ?? '?'} size="md" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-semibold text-fg">{user?.name ?? '—'}</p>
                <p className="font-mono text-[12px] text-fg-subtle">{user?.sno ?? '—'}</p>
              </div>
              {user?.mustChangePassword ? (
                <Badge tone="warning" className="shrink-0">
                  需修改初始密码
                </Badge>
              ) : null}
            </div>

            <dl className="mt-4 grid grid-cols-1 gap-2 rounded-xl bg-surface-2/70 p-3 text-[13px] sm:grid-cols-3">
              <div>
                <dt className="text-[11.5px] text-fg-subtle">当前身份</dt>
                <dd className="mt-0.5 font-medium text-fg">
                  {currentWorkspace ? ROLE_LABEL[currentWorkspace.role] ?? currentWorkspace.role : '—'}
                  {platform ? ' · 平台管理员' : ''}
                </dd>
              </div>
              <div>
                <dt className="text-[11.5px] text-fg-subtle">班级职务</dt>
                <dd className="mt-0.5 font-medium text-fg">{currentWorkspace?.duty ?? '未设置'}</dd>
              </div>
              <div>
                <dt className="text-[11.5px] text-fg-subtle">管理权限</dt>
                <dd className="mt-0.5 font-medium text-fg">
                  {currentWorkspace?.canManage ? '可管理班务' : '普通成员'}
                </dd>
              </div>
            </dl>
          </SectionBlock>

          {/* 补齐后端 /auth/sessions 与 /auth/sessions/revoke-all */}
          <SessionsCard />

          <SectionBlock
            title={
              <span className="inline-flex items-center gap-1.5">
                <Building2 className="size-4 text-brand" aria-hidden />
                我的工作区
              </span>
            }
            badge={<Badge tone="outline">{workspaces.length} 个班级</Badge>}
          >
            {workspaces.length === 0 ? (
              <p className="text-[13px] text-fg-muted">
                还没有加入任何班级。请联系班长把你加入花名册。
              </p>
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2">
                {workspaces.map((ws) => {
                  const active = ws.slug === currentWorkspace?.slug;
                  return (
                    <li key={ws.slug}>
                      <button
                        type="button"
                        onClick={() => setWorkspace(ws.slug)}
                        className={cn(
                          'flex min-h-[52px] w-full items-center gap-2.5 rounded-[12px] border px-3 py-2 text-left transition-all',
                          active
                            ? 'border-brand/50 bg-brand-soft shadow-sm'
                            : 'border-border bg-surface hover:border-border-strong hover:bg-surface-hover',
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
                          <span
                            className={cn(
                              'block truncate text-[13px] font-medium',
                              active ? 'text-brand' : 'text-fg',
                            )}
                          >
                            {ws.name}
                          </span>
                          <span className="block truncate font-mono text-[11px] text-fg-subtle">
                            {ws.code}
                          </span>
                        </span>
                        <Badge tone={ws.canManage ? 'brand' : 'neutral'} className="shrink-0">
                          {ROLE_LABEL[ws.role] ?? ws.role}
                        </Badge>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </SectionBlock>
        </div>

        <div className="min-w-0 space-y-4">
          <PushSettingsCard />
          <AppearanceCard />
          <AboutDiagnosticsCard />
        </div>
      </div>

      <ChangePasswordDialog
        open={passwordOpen}
        onOpenChange={setPasswordOpen}
        onSuccess={() => setReloginOpen(true)}
      />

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
    </PageContainer>
  );
}
