import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Laptop, LogOut, MonitorSmartphone, RefreshCw, ShieldAlert, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Dialog, SectionBlock, SkeletonRows, useToast } from '@/components/ui';
import { api, errorMessage, tokenStore } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTimeFull } from '@/lib/datetime';

interface AuthSessionItem {
  id: string;
  ua: string | null;
  ip: string | null;
  createdAt: string;
  expiresAt: string;
}

interface SessionsResponse {
  items: AuthSessionItem[];
}

function parseDeviceLabel(ua: string | null): { label: string; mobile: boolean } {
  if (!ua) return { label: '未知设备', mobile: false };
  const s = ua.toLowerCase();
  const isAndroid = s.includes('android');
  const isIos = s.includes('iphone') || s.includes('ipad');
  const isMac = s.includes('mac os') || s.includes('macintosh');
  const isWin = s.includes('windows');
  const isLinux = s.includes('linux') && !isAndroid;

  let os = '其他系统';
  if (isAndroid) os = 'Android';
  else if (isIos) os = 'iOS';
  else if (isMac) os = 'macOS';
  else if (isWin) os = 'Windows';
  else if (isLinux) os = 'Linux';

  let client = '';
  if (s.includes('classplus') || s.includes('okhttp')) client = 'ClassPlus 客户端';
  else if (s.includes('edg/')) client = 'Edge';
  else if (s.includes('chrome/')) client = 'Chrome';
  else if (s.includes('firefox/')) client = 'Firefox';
  else if (s.includes('safari/')) client = 'Safari';

  return {
    label: client ? `${os} · ${client}` : os,
    mobile: isAndroid || isIos,
  };
}

/**
 * 活跃登录会话管理卡片：
 * 补齐后端已实现但前端长期缺失的 `GET /auth/sessions` 与 `POST /auth/sessions/revoke-all`。
 */
export function SessionsCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [confirmMode, setConfirmMode] = useState<'others' | 'all' | null>(null);

  const sessionsQ = useQuery({
    queryKey: ['auth', 'sessions'],
    queryFn: () => api.get<SessionsResponse>('/auth/sessions'),
  });

  const revokeMut = useMutation({
    mutationFn: (mode: 'others' | 'all') =>
      api.post<{ ok: boolean; revokedSessions: number }>(
        '/auth/sessions/revoke-all',
        mode === 'others' && tokenStore.refresh()
          ? { refreshToken: tokenStore.refresh() }
          : {},
      ),
    onSuccess: async (res, mode) => {
      setConfirmMode(null);
      if (mode === 'all') {
        toast.success(`已下线全部 ${res.revokedSessions} 台设备，正在退出登录`);
        await logout();
        void navigate({ to: '/login', replace: true });
        return;
      }
      toast.success(
        res.revokedSessions > 0
          ? `已下线其他 ${res.revokedSessions} 台设备`
          : '没有其他在线设备需要下线',
      );
      void qc.invalidateQueries({ queryKey: ['auth', 'sessions'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const items = sessionsQ.data?.items ?? [];

  return (
    <>
      <SectionBlock
        title="登录设备与会话"
        description="查看当前账号在各端的有效登录会话，发现异常可一键下线"
        badge={<Badge tone="neutral">{items.length} 台活跃</Badge>}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void sessionsQ.refetch()}
              loading={sessionsQ.isFetching}
            >
              <RefreshCw className="size-3.5" aria-hidden />
              刷新
            </Button>
            {items.length > 1 ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setConfirmMode('others')}
              >
                仅下线其他设备
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="danger"
              onClick={() => setConfirmMode('all')}
              disabled={items.length === 0}
            >
              <LogOut className="size-3.5" aria-hidden />
              全部下线
            </Button>
          </div>
        }
      >
        {sessionsQ.isLoading ? (
          <SkeletonRows rows={3} />
        ) : sessionsQ.isError ? (
          <p className="text-[13px] text-danger">{errorMessage(sessionsQ.error)}</p>
        ) : items.length === 0 ? (
          <div className="flex items-center gap-2 py-3 text-[13px] text-fg-muted">
            <MonitorSmartphone className="size-4 shrink-0 text-fg-subtle" aria-hidden />
            <span>当前暂无活跃的刷新令牌会话记录</span>
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {items.map((item, idx) => {
              const info = parseDeviceLabel(item.ua);
              const Icon = info.mobile ? Smartphone : Laptop;
              return (
                <li
                  key={item.id}
                  className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-fg-muted">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13.5px] font-medium text-fg">{info.label}</span>
                        {idx === 0 ? <Badge tone="brand">最近活跃</Badge> : null}
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-fg-subtle">
                        IP：{item.ip || '未知'} · 登录：{formatDateTimeFull(item.createdAt)}
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 pl-10 text-[11.5px] text-fg-subtle sm:pl-0 sm:text-right">
                    过期：{formatDateTimeFull(item.expiresAt)}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SectionBlock>

      <Dialog
        open={confirmMode !== null}
        onOpenChange={(open) => { if (!open) setConfirmMode(null); }}
        title={confirmMode === 'all' ? '下线全部设备？' : '下线其他设备？'}
        description={
          confirmMode === 'all'
            ? '包括本设备在内的所有登录会话都将立即失效，你需要重新登录。'
            : '保留当前设备的登录态，其余手机与电脑会话将立即吊销。'
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmMode(null)}>
              取消
            </Button>
            <Button
              variant={confirmMode === 'all' ? 'danger' : 'primary'}
              loading={revokeMut.isPending}
              onClick={() => {
                if (confirmMode) revokeMut.mutate(confirmMode);
              }}
            >
              <ShieldAlert className="size-3.5" aria-hidden />
              {confirmMode === 'all' ? '确认全部下线' : '确认下线其他设备'}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-fg-muted">
          {confirmMode === 'all'
            ? '如果账号曾在公共电脑上登录或怀疑密码泄露，建议先下线全部设备并立即修改密码。'
            : '当前浏览器的会话将被保留，其他已登录终端在下次刷新令牌时会自动退出。'}
        </p>
      </Dialog>
    </>
  );
}
