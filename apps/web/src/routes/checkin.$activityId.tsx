import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import {
  Archive,
  ArrowLeft,
  Ban,
  CalendarClock,
  Camera,
  CopyPlus,
  Download,
  Ellipsis,
  FileDown,
  KeyRound,
  Pause,
  Pencil,
  Play,
  QrCode,
  RefreshCw,
  ScanLine,
  Monitor,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Dropdown, DropdownDivider, DropdownItem, DropdownLabel } from '@/components/Dropdown';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { AttendancePanel } from '@/features/checkin/AttendancePanel';
import { CheckinStatsRow } from '@/features/checkin/CheckinStatsRow';
import { NewActivityDialog } from '@/features/checkin/NewActivityDialog';
import { QrCodeDialog } from '@/features/checkin/QrCodeDialog';
import { ScanCheckinDialog } from '@/features/checkin/ScanCheckinDialog';
import { SelfCheckinPanel } from '@/features/checkin/SelfCheckinPanel';
import { checkinApi, downloadAttendanceXlsx } from '@/features/checkin/api';
import { checkinKeys } from '@/features/checkin/keys';
import {
  ACTIVITY_STATUS_META,
  ACTIVITY_TYPE_META,
  DEAD_STATUSES,
  PHASE_META,
  derivePhase,
  formatDateTimeFull,
  formatRange,
  methodsLabel,
} from '@/features/checkin/meta';
import type { ActivityStatus } from '@/features/checkin/types';

/**
 * 合法状态流转白名单 —— 与后端 `apps/api/src/modules/activity/activity.policy.ts`
 * 的 `ACTIVITY_STATUS_FLOW` 逐条对齐。前端只用它决定「显示哪些按钮」，
 * 真正的校验在后端（白名单之外一律 400，所以这里绝不多造按钮）。
 */
const STATUS_FLOW: Record<ActivityStatus, readonly ActivityStatus[]> = {
  draft: ['open', 'cancelled', 'archived'],
  open: ['paused', 'closed', 'cancelled', 'archived'],
  paused: ['open', 'closed', 'cancelled', 'archived'],
  closed: ['cancelled', 'archived'],
  cancelled: ['archived'],
  archived: [],
};

/** 受保护路由：单个活动签到 `/checkin/$activityId` */
export function CheckinActivityPage() {
  // 路由树里这个页面挂在 pathless 布局（id: 'app'）下，route id 不是 `/checkin/$activityId`，
  // 用 `strict: false` 取当前匹配的全部参数，避免硬编码 from 与路由表耦合。
  const params = useParams({ strict: false }) as { activityId?: string };
  const activityId = params.activityId ?? '';
  /**
   * 活动详情页的整块管理能力（编辑/二维码/导出/更多、考勤明细、风险、待审）
   * 都属于**班委**，不是班长专属 —— 后端 `PATCH /activities/:id`、
   * `/checkins`、`/risks` 要求的都是 `class_officer`。
   * 原来整页用 `canManage`（班长），学委/团支书等委员进来只看得到学生视角。
   */
  const { canOfficer } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [qrOpen, setQrOpen] = useState(false);
  /** 移动端的「反向扫码」：班委拿手机扫学生出示的个人码 */
  const [scanOpen, setScanOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  /** 班委视角的待审条数（明细是唯一准确来源，回填给顶部统计卡） */
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  /** 班委视角的「未签退」条数（明细 `checkoutMissing` 计数，同样回填给统计卡） */
  const [checkoutMissingCount, setCheckoutMissingCount] = useState<number | null>(null);

  const detailQuery = useQuery({
    queryKey: checkinKeys.detail(activityId),
    queryFn: () => checkinApi.detail(activityId),
  });
  const activity = detailQuery.data;
  /** 活动是否开启了扫码方式（服务端签发二维码时会校验，没开就不显示按钮） */
  const qrEnabled = (activity?.policy?.methods ?? []).includes('qr');

  // 风险条数：`GET /activities/:id/risks` 只给班委，学生视角不拉也不显示
  const risksQuery = useQuery({
    queryKey: checkinKeys.risks(activityId),
    queryFn: () => checkinApi.risks(activityId),
    enabled: canOfficer && Boolean(activityId),
  });

  const statusMutation = useMutation({
    mutationFn: (status: ActivityStatus) => checkinApi.setStatus(activityId, status),
    onSuccess: (_data, status) => {
      void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(activityId), exact: true });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      const meta = ACTIVITY_STATUS_META[status];
      toast.success(`活动已${meta ? meta.label.replace('已', '') : '更新'}`);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: () =>
      api.del<{ ok: boolean; id: string; status: string }>(
        `/activities/${encodeURIComponent(activityId)}`,
      ),
    onSuccess: () => {
      setDeleteOpen(false);
      toast.success('活动已删除', '记录会保留，活动已标记为已取消');
      void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(activityId), exact: true });
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const exportMutation = useMutation({
    mutationFn: () => downloadAttendanceXlsx(activityId, `activity-${activityId}-checkins.xlsx`),
    onSuccess: (name) => toast.success('已开始下载', name),
    onError: (error) => toast.error(errorMessage(error)),
  });

  /**
   * POST /activities/:id/duplicate —— 复制为草稿：
   * 只搬配置（标题+「（副本）」/类型/说明/签到策略/计分策略），起止时间后移 7 天，
   * 签到记录/报名组别/积分都不复制，成功后直接跳到新活动详情继续编辑。
   */
  const duplicateMutation = useMutation({
    mutationFn: () =>
      api.post<{ id: string; title: string; status: string }>(
        `/activities/${encodeURIComponent(activityId)}/duplicate`,
      ),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      toast.success('已复制为新活动', `${data.title} · 草稿（时间已后移 7 天）`);
      // 同一路由换参数不会重挂载组件，先把上一份活动的本地态清干净
      setPendingCount(null);
      setCheckoutMissingCount(null);
      setQrOpen(false);
      void navigate({ to: '/checkin/$activityId', params: { activityId: data.id } });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const backLink = (
    <Link
      to="/checkin"
      className="inline-flex h-11 items-center gap-1 text-fg-muted transition-colors hover:text-fg sm:h-auto"
    >
      <ArrowLeft className="size-3.5" aria-hidden />
      签到
    </Link>
  );

  if (detailQuery.isError) {
    return (
      <div className="space-y-4">
        <PageHeader title="活动签到" breadcrumb={backLink} />
        <Card className="flex flex-col items-center gap-2 py-12 text-center">
          <p className="text-[13px] font-medium text-fg">活动加载失败</p>
          <p className="max-w-sm text-[12px] text-fg-muted">{errorMessage(detailQuery.error)}</p>
          <div className="mt-1 flex gap-2">
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="size-3.5" />}
              onClick={() => void detailQuery.refetch()}
            >
              重试
            </Button>
            <Link to="/checkin">
              <Button variant="ghost" size="sm">
                返回列表
              </Button>
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  if (!activity) {
    return (
      <div className="space-y-4">
        <PageHeader title="活动签到" breadcrumb={backLink} />
        <Card className="space-y-3">
          <Skeleton className="h-5 w-2/5" />
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-16 rounded-card" />
            ))}
          </div>
          <Skeleton className="h-40 w-full rounded-card" />
        </Card>
      </div>
    );
  }

  const statusMeta = ACTIVITY_STATUS_META[activity.status] ?? {
    label: activity.status,
    tone: 'neutral' as const,
  };
  const typeMeta = ACTIVITY_TYPE_META[activity.type] ?? {
    label: activity.type,
    tone: 'neutral' as const,
  };
  const dead = DEAD_STATUSES.includes(activity.status);
  const phase = activity.phase ?? derivePhase(activity);
  const phaseMeta = PHASE_META[phase];
  /** 当前状态允许走到的下一步（白名单直出，按钮显示与否只看它） */
  const flow = STATUS_FLOW[activity.status] ?? [];
  const canPublish = activity.status === 'draft' && flow.includes('open');
  const canResume = activity.status === 'paused' && flow.includes('open');
  const canPause = activity.status === 'open' && flow.includes('paused');
  // 「更多」里的三项：归档（终态）/ 取消（通道关闭但可再归档）/ 删除（软删，同 cancelled）
  const canArchive = flow.includes('archived');
  const canCancel = flow.includes('cancelled');
  // 已取消无需再删；已归档是终态，删除反而会把它降级回 cancelled
  const canDelete = activity.status !== 'cancelled' && activity.status !== 'archived';
  /** 触控区域：移动端 44px，桌面回到 36px */
  const actionClass = 'h-11 sm:h-9';

  return (
    <div className="space-y-4">
      <PageHeader
        title={activity.title}
        breadcrumb={backLink}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone={statusMeta.tone} dot>
              {statusMeta.label}
            </Badge>
            <Badge tone={typeMeta.tone}>{typeMeta.label}</Badge>
            {/* 相位是「签到时机」，与上面的发布状态是两个维度，标题前缀避免误读 */}
            <Badge tone={phaseMeta.tone} dot>
              签到·{phaseMeta.label}
            </Badge>
            <span className="inline-flex items-center gap-1 text-[12px] text-fg-muted">
              <CalendarClock className="size-3.5" aria-hidden />
              {formatRange(activity.startAt, activity.endAt)}
            </span>
            <span className="font-mono text-[11px] text-fg-subtle">{activity.code}</span>
          </span>
        }
        actions={
          canOfficer ? (
            <>
              <Button
                variant="outline"
                /*
                  窄屏收进「更多」。

                  活动详情页头在 320px 上有 5 个动作（编辑/二维码/投屏或反向扫码/
                  导出 Excel/更多），总宽约 540px。以前靠 `overflow-x-auto` 横滚，
                  结果「更多」被推出屏幕（x=552）且下拉面板被裁 —— 详情见
                  PageHeader 里的注释。现在允许折行之后，5 个动作仍要占 3 行，
                  首屏被按钮吃掉太多。

                  「编辑」和「导出 Excel」都是**课前准备**动作，不是站在教室里
                  要点的；挪进「更多」（菜单项带 `sm:hidden`，桌面不变）。
                  于是手机页头只剩：二维码 / 反向扫码 / 更多。
                */
                className={`${actionClass} hidden sm:inline-flex`}
                leftIcon={<Pencil className="size-4" />}
                onClick={() => setEditOpen(true)}
              >
                编辑
              </Button>
              {canPublish ? (
                <Button
                  className={actionClass}
                  leftIcon={<Play className="size-4" />}
                  loading={statusMutation.isPending}
                  onClick={() => statusMutation.mutate('open')}
                >
                  发布活动
                </Button>
              ) : null}
              {/*
                只在活动真的开启了「二维码」方式时才显示。
                服务端签二维码时会校验 methods 含 qr（否则 400 qr_not_enabled），
                按钮照旧显示等于让班委点了才吃一记红字报错 —— 未开启时不显示。
              */}
              {!dead && qrEnabled ? (
                <Button
                  variant="outline"
                  className={actionClass}
                  leftIcon={<QrCode className="size-4" />}
                  onClick={() => setQrOpen(true)}
                >
                  二维码
                </Button>
              ) : null}
              {/*
                同一个位置，两种设备给不同的动作：
                按**输入方式**分流，不按宽度：
                  鼠标/触控板（pointer: fine）→ 投屏大屏，教室里投影用
                  手指（pointer: coarse）    → 反向扫码，班委拿手机扫学生的个人码
                原来用 `sm:` 断点，手机横屏（≥640px）会变成「只有投屏大屏、
                没有反向扫码」—— 而横屏正是扫学生码最舒服的姿势。
              */}
              {!dead ? (
                /*
                  设备分流挂在**外层 Link** 上，样式仍由内层 Button 提供 ——
                  之前为了改成 `pointer-fine:` 把 Button 换成了裸 Link，
                  于是这一颗没有边框/内边距/圆角，和旁边的「编辑/二维码」不一样。
                */
                <Link
                  to="/screen/$activityId"
                  params={{ activityId: activity.id }}
                  className="hidden pointer-fine:inline-flex"
                >
                  <Button variant="outline" className={actionClass} leftIcon={<Monitor className="size-4" />}>
                    投屏大屏
                  </Button>
                </Link>
              ) : null}
              {!dead ? (
                /**
                 * 反向扫码：班委扫**学生出示的个人码**，走 `POST .../checkin` +
                 * `method:'reverse_qr'` + `userToken`。
                 *
                 * 原来这里打开的是 `ScanCheckinDialog` —— 那是「扫大屏活动码」的弹窗，
                 * 会把扫到的内容当活动 token 提交，而学生个人码是 base64url 的
                 * 自包含令牌，后端查 CheckinChallenge 必然 404 → 班委会看到
                 * 「二维码无效，请重新扫码」，反复扫同一个人永远失败。
                 * 正确入口是专门的 /scan-students 页。
                 */
                <Link
                  to="/scan-students"
                  search={{ activityId: activity.id }}
                  className="pointer-fine:hidden"
                >
                  <Button variant="outline" className={actionClass} leftIcon={<ScanLine className="size-4" />}>
                    反向扫码
                  </Button>
                </Link>
              ) : null}
              <Button
                variant="outline"
                className={`${actionClass} hidden sm:inline-flex`}
                leftIcon={<FileDown className="size-4" />}
                loading={exportMutation.isPending}
                onClick={() => exportMutation.mutate()}
              >
                导出 Excel
              </Button>
              {/* 「更多」：复制活动 + 生命周期收尾动作（归档 / 取消 / 删除，一律二次确认） */}
              <Dropdown
                widthClass="w-56"
                trigger={({ toggle }) => (
                  <Button
                    variant="outline"
                    className={actionClass}
                    leftIcon={<Ellipsis className="size-4" />}
                    aria-haspopup="menu"
                    onClick={toggle}
                  >
                    更多
                  </Button>
                )}
              >
                {({ close }) => (
                  <>
                    <DropdownLabel>活动操作</DropdownLabel>
                    {/*
                      这两个在桌面是页头按钮，窄屏被 `hidden sm:inline-flex` 藏掉了，
                      这里补一份（菜单项带 `sm:hidden`，桌面不会重复出现）。
                    */}
                    <DropdownItem
                      className="sm:hidden"
                      icon={<Pencil className="size-3.5" />}
                      onClick={() => {
                        close();
                        setEditOpen(true);
                      }}
                    >
                      编辑活动
                    </DropdownItem>
                    <DropdownItem
                      className="sm:hidden"
                      icon={<FileDown className="size-3.5" />}
                      disabled={exportMutation.isPending}
                      onClick={() => {
                        close();
                        exportMutation.mutate();
                      }}
                    >
                      导出 Excel
                    </DropdownItem>
                    <DropdownItem
                      icon={<CopyPlus className="size-3.5" />}
                      disabled={duplicateMutation.isPending}
                      onClick={() => {
                        close();
                        duplicateMutation.mutate();
                      }}
                    >
                      复制活动
                    </DropdownItem>
                    <DropdownItem
                      icon={<ScanLine className="size-3.5" />}
                      onClick={() => {
                        close();
                        void navigate({
                          to: '/scan-students',
                          search: { activityId: activity.id },
                        });
                      }}
                    >
                      扫学生码
                    </DropdownItem>
                    {!dead ? (
                      <>
                        <DropdownDivider />
                        <DropdownLabel>签到控制</DropdownLabel>
                        {canPause ? (
                          <DropdownItem
                            icon={<Pause className="size-3.5" />}
                            disabled={statusMutation.isPending}
                            onClick={() => {
                              close();
                              statusMutation.mutate('paused');
                            }}
                          >
                            暂停签到
                          </DropdownItem>
                        ) : null}
                        {canResume ? (
                          <DropdownItem
                            icon={<Play className="size-3.5" />}
                            disabled={statusMutation.isPending}
                            onClick={() => {
                              close();
                              statusMutation.mutate('open');
                            }}
                          >
                            恢复签到
                          </DropdownItem>
                        ) : null}
                      </>
                    ) : null}
                    <DropdownDivider />
                    <DropdownLabel>状态流转</DropdownLabel>
                    {canArchive ? (
                      <DropdownItem
                        icon={<Archive className="size-3.5" />}
                        disabled={statusMutation.isPending || deleteMutation.isPending}
                        onClick={() => {
                          close();
                          statusMutation.mutate('archived');
                        }}
                      >
                        归档活动
                      </DropdownItem>
                    ) : null}
                    {canCancel ? (
                      <DropdownItem
                        icon={<Ban className="size-3.5" />}
                        disabled={statusMutation.isPending || deleteMutation.isPending}
                        onClick={() => {
                          close();
                          statusMutation.mutate('cancelled');
                        }}
                      >
                        取消活动
                      </DropdownItem>
                    ) : null}
                    {canDelete ? (
                      <>
                        <DropdownDivider />
                        <DropdownItem
                          icon={<Trash2 className="size-3.5" />}
                          disabled={statusMutation.isPending || deleteMutation.isPending}
                          onClick={() => {
                            close();
                            setDeleteOpen(true);
                          }}
                        >
                          <span className="text-danger">删除活动</span>
                        </DropdownItem>
                      </>
                    ) : null}
                  </>
                )}
              </Dropdown>
            </>
          ) : null
        }
      />

      {/**
        学生视角：**先给签到按钮**，统计卡排到后面。
        375×667 上原先标题+徽章+5 张统计卡+到场率就吃掉整屏，
        「我要签到」落在首屏之外，学生扫码进来后看不到任何可操作的东西。
        班委视角仍然统计优先（他们进来就是看数字的）。
      */}
      {canOfficer ? (
        <>
          <CheckinStatsRow
            stats={activity.stats}
            pending={pendingCount ?? activity.stats?.pending ?? null}
            checkoutMissing={checkoutMissingCount}
            phase={activity.phase}
            risks={risksQuery.data ? risksQuery.data.items.length : null}
          />
          <AttendancePanel
            activity={activity}
            canManage={canOfficer}
            onPendingChange={setPendingCount}
            onCheckoutMissingChange={setCheckoutMissingCount}
          />
        </>
      ) : (
        <>
          <SelfCheckinPanel activity={activity} />
          <CheckinStatsRow stats={activity.stats} pending={null} checkoutMissing={null} risks={null} />
        </>
      )}

      <Card padding="sm">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <InfoItem label="应到人数" value={`${activity.stats?.total ?? activity.totalMembers} 人`} />
          <InfoItem label="签到窗口" value={`开始前 ${activity.policy?.windowMin ?? 15} 分钟`} />
          <InfoItem label="签到方式" value={methodsLabel(activity.policy?.methods)} />
        </div>
        {activity.description ? (
          <p className="mt-3 border-t border-border pt-2.5 text-[12px] leading-relaxed text-fg-muted">
            {activity.description}
          </p>
        ) : null}
        <p className="mt-2 text-[11px] text-fg-subtle">
          计分：{activity.scorePolicy?.eventPoints ?? 0} 分 / 次 · 最后更新 {formatDateTimeFull(activity.updatedAt)}
        </p>
      </Card>

      {!canOfficer && dead ? (
        <Card>
          <EmptyState
            size="sm"
            title="活动已结束"
            description="签到通道已关闭，如需补签请联系班委。"
            action={
              <Link to="/checkin">
                <Button variant="outline" size="sm" leftIcon={<Camera className="size-3.5" />}>
                  返回列表
                </Button>
              </Link>
            }
          />
        </Card>
      ) : null}

      {canOfficer && qrOpen ? (
        <QrCodeDialog
          open={qrOpen}
          onOpenChange={setQrOpen}
          activityId={activity.id}
          activityTitle={activity.title}
        />
      ) : null}

      {canOfficer && activity ? (
        <ScanCheckinDialog
          open={scanOpen}
          onOpenChange={setScanOpen}
          activityId={activity.id}
          activityTitle={activity.title}
          direction="in"
        />
      ) : null}

      {canOfficer && activity ? (
        <NewActivityDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          classCode={activity.classCode}
          activity={activity}
          onUpdated={() => {
            void queryClient.invalidateQueries({ queryKey: checkinKeys.detail(activityId), exact: true });
            void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
          }}
        />
      ) : null}

      <Dialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="删除活动？"
        description="记录会保留，活动标记为已取消"
        dismissible={!deleteMutation.isPending}
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => setDeleteOpen(false)}
              disabled={deleteMutation.isPending}
            >
              再想想
            </Button>
            <Button
              variant="danger"
              loading={deleteMutation.isPending}
              leftIcon={<Trash2 className="size-4" />}
              onClick={() => deleteMutation.mutate()}
            >
              删除活动
            </Button>
          </>
        }
      >
        <div className="space-y-2 text-[13px] text-fg-muted">
          <p>「{activity.title}」将被删除：</p>
          <ul className="list-disc space-y-1 pl-5 text-[12px]">
            <li>记录会保留：签到、签退、审批留痕一条都不删，导出 Excel 仍可下载</li>
            <li>活动标记为已取消（cancelled），签到与签退通道立即关闭</li>
            <li>删除是软删：不会退回到「进行中」，之后只能再归档</li>
          </ul>
        </div>
      </Dialog>

      <div className="flex items-center justify-between gap-2 text-[11px] text-fg-subtle">
        <span className="inline-flex items-center gap-1">
          <KeyRound className="size-3" aria-hidden />
          二维码由服务端签发，30 秒轮换、限次使用
        </span>
        <span className="inline-flex items-center gap-1">
          <Download className="size-3" aria-hidden />
          导出列：学号 / 姓名 / 状态 / 签到·签退时间 / 方式 / 审批 / 距围栏·精度
        </span>
      </div>
    </div>
  );
}

function InfoItem({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] text-fg-subtle">{label}</p>
      <div className="mt-0.5 truncate text-[13px] font-medium text-fg">{value}</div>
    </div>
  );
}
