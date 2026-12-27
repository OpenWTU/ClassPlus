import { Link } from '@tanstack/react-router';
import { Archive, QrCode } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { WeChatGuideBanner } from '@/components/WeChatGuideBanner';
import { buttonClass, PageContainer, QuickPills } from '@/components/ui';
import { CheckinHome } from '@/features/checkin/CheckinFocus';
import { CheckinManageView } from '@/features/checkin/CheckinManageView';
import { PresenceStatusBadge } from '@/features/checkin/PresenceRosterCard';
import { ScanCheckinDialog } from '@/features/checkin/ScanCheckinDialog';
import { useAuth } from '@/lib/auth';
import { clearScanLanding, primeScanFromPath } from '@/features/checkin/scanLanding';

interface QrLanding {
  activityId: string | null;
  token: string | null;
  scan: boolean;
  all: boolean;
}

function readLanding(): QrLanding {
  if (typeof window === 'undefined') {
    return { activityId: null, token: null, scan: false, all: false };
  }
  const params = new URLSearchParams(window.location.search);
  return {
    activityId: params.get('a'),
    token: params.get('t'),
    scan: params.get('scan') === '1',
    all: params.get('all') === '1',
  };
}

type Segment = 'mine' | 'manage';

/** 受保护路由：签到 `/checkin`（全端响应式重构版） */
export function CheckinPage() {
  const { canOfficer, currentWorkspace } = useAuth();

  const [landing] = useState<QrLanding>(readLanding);
  const [segment, setSegment] = useState<Segment>('mine');
  const [autoToken, setAutoToken] = useState<string | null>(landing.token);
  const [landingOpen, setLandingOpen] = useState(Boolean(landing.token || landing.scan));

  /**
   * 外部浏览器扫码落地（`/checkin?a=..&t=..`）：
   *  - 一挂载就保留原地址并把 30 秒大屏码换成 5 分钟登录缓冲票据；
   *  - 不再立刻 replaceState 抹掉 URL：定位授权/票据交换失败时刷新仍能续上；
   *  - 签到成功或用户关闭弹窗后再清掉查询串，避免刷新重复提交。
   */
  useEffect(() => {
    if (!landing.token) return;
    primeScanFromPath(`${window.location.pathname}${window.location.search}`);
  }, [landing]);

  const clearLandingUrl = () => {
    if (typeof window !== 'undefined' && window.location.search) {
      window.history.replaceState({}, '', '/checkin');
    }
  };

  const landingDialog = (
    <ScanCheckinDialog
      open={landingOpen}
      onOpenChange={(open) => {
        setLandingOpen(open);
        if (!open) {
          setAutoToken(null);
          clearScanLanding();
          clearLandingUrl();
        }
      }}
      activityId={landing.activityId}
      autoToken={autoToken}
      onSuccess={() => {
        clearScanLanding();
        clearLandingUrl();
      }}
    />
  );

  if (!canOfficer) {
    return (
      <PageContainer maxWidth="narrow">
        <PageHeader
          compact
          title="签到"
          description={currentWorkspace?.name ?? '未选择班级'}
          actions={
            landing.activityId ? (
              <PresenceStatusBadge activityId={landing.activityId} />
            ) : undefined
          }
        />
        <WeChatGuideBanner scene="扫码签到与定位" />
        <CheckinHome embedded forceAll={landing.all} />
        {landingDialog}
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title="签到"
        description={
          currentWorkspace
            ? `${currentWorkspace.name} · 支持扫码/定位签到与班委考勤管理`
            : '未选择班级'
        }
        actions={
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <QuickPills
              aria-label="签到视图切换"
              value={segment}
              onChange={setSegment}
              options={[
                { value: 'mine', label: '我的签到' },
                { value: 'manage', label: '管理签到' },
              ]}
            />
            <Link
              to="/scan-students"
              className={buttonClass({ variant: 'outline', size: 'sm' })}
            >
              <QrCode className="size-3.5" aria-hidden />
              扫学生码
            </Link>
            <Link
              to="/archive"
              className={buttonClass({ variant: 'ghost', size: 'sm' })}
            >
              <Archive className="size-3.5" aria-hidden />
              考勤归档
            </Link>
          </div>
        }
      />

      <WeChatGuideBanner scene="扫码签到与定位" />
      {segment === 'manage' ? (
        <CheckinManageView onOpenMine={() => setSegment('mine')} />
      ) : (
        <div className="mx-auto max-w-3xl">
          <CheckinHome embedded forceAll={landing.all} />
        </div>
      )}

      {landingDialog}
    </PageContainer>
  );
}
