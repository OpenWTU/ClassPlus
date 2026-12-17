import { Tabs } from '@/components/ui/tabs';
import { PageHeader } from '@/components/PageHeader';
import { useAuth } from '@/lib/auth';
import { useEffect, useState } from 'react';
import { CheckinHome } from '@/features/checkin/CheckinFocus';
import { CheckinManageView } from '@/features/checkin/CheckinManageView';
import { ScanCheckinDialog } from '@/features/checkin/ScanCheckinDialog';

/**
 * `/checkin` —— 意图优先的签到页。
 *
 * 两条视图，按 `canManage` 分段（不是把班委块叠在学生页上）：
 *  - 学生：`CheckinHome` —— 一屏一个结论，零点击能签就零点击；
 *  - 班委：顶部分段控件「我的签到 / 管理」，我的签到 = 同一个 `CheckinHome`（班委也要签到），
 *    管理 = `CheckinManageView`（搜索 / 筛选 / 新建 / 卡片网格 / 我的签到，原样保留）。
 *
 * 落地参数（大屏二维码 `/checkin?a=<id>&t=<token>`、底栏扫码 `/checkin?scan=1`）仍在
 * 这里处理：读一次原始 query、清掉 URL、把 token 交给 `ScanCheckinDialog` 自动提交。
 * `?all=1` 只做一件事：把「其它活动」折叠区初始展开。
 */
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

export function CheckinPage() {
  const { canOfficer, currentWorkspace } = useAuth();

  const [landing] = useState<QrLanding>(readLanding);
  const [segment, setSegment] = useState<Segment>('mine');
  const [autoToken, setAutoToken] = useState<string | null>(landing.token);
  const [landingOpen, setLandingOpen] = useState(Boolean(landing.token || landing.scan));

  useEffect(() => {
    if (!landing.token && !landing.scan) return;
    // 限次 token 只允许用一次：清掉 URL，刷新页面不会重复提交
    window.history.replaceState({}, '', '/checkin');
  }, [landing]);

  const landingDialog = (
    <ScanCheckinDialog
      open={landingOpen}
      onOpenChange={(open) => {
        setLandingOpen(open);
        if (!open) setAutoToken(null);
      }}
      activityId={landing.activityId}
      autoToken={autoToken}
    />
  );

  /* ---------------------------------------------------------------- 学生 */

  /**
   * 用 `canOfficer`（班委及以上）而不是 `canManage`（班长及以上）。
   *
   * 签到管理（新建活动、二维码、代签、导出）是**班委**的权限，
   * 后端 `POST /activities` 要求的也是 `@RequireRole('class_officer')`。
   * 原来前端拿 `canManage` 判断，学委/团支书/各委员全被挡在「我的签到」页，
   * 点不到「新建活动」—— 前后端口径不一致。
   */
  if (!canOfficer) {
    return (
      <>
        <CheckinHome forceAll={landing.all} />
        {landingDialog}
      </>
    );
  }

  /* ---------------------------------------------------------------- 班委 */

  return (
    <div className="space-y-4">
      <PageHeader
        title="签到"
        description={currentWorkspace?.name ?? '未选择班级'}
        actions={
          <Tabs
            variant="pill"
            items={[
              { value: 'mine', label: '我的签到' },
              { value: 'manage', label: '管理' },
            ]}
            value={segment}
            onChange={(value) => setSegment(value as Segment)}
          />
        }
      />

      {segment === 'manage' ? (
        <CheckinManageView onOpenMine={() => setSegment('mine')} />
      ) : (
        <CheckinHome embedded forceAll={landing.all} />
      )}

      {landingDialog}
    </div>
  );
}
