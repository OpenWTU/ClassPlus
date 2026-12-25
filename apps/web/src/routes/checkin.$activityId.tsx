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
  Monitor,
  Pause,
  Pencil,
  Play,
  QrCode,
  RefreshCw,
  ScanLine,
  Share2,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Dropdown, DropdownDivider, DropdownItem, DropdownLabel } from '@/components/Dropdown';
import { PageHeader } from '@/components/PageHeader';
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  FilterBar,
  PageContainer,
  QuickPills,
  Skeleton,
  useToast,
} from '@/components/ui';
import { AttendancePanel } from '@/features/checkin/AttendancePanel';
import { CheckinStatsRow } from '@/features/checkin/CheckinStatsRow';
import { NewActivityDialog } from '@/features/checkin/NewActivityDialog';
import {
  PresenceRosterCard,
  PresenceStatusBadge,
} from '@/features/checkin/PresenceRosterCard';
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
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { caps } from '@/lib/capability';

const STATUS_FLOW: Record<ActivityStatus, readonly ActivityStatus[]> = {
  draft: ['open', 'cancelled', 'archived'],
  open: ['paused', 'closed', 'cancelled', 'archived'],
  paused: ['open', 'closed', 'cancelled', 'archived'],
  closed: ['cancelled', 'archived'],
  cancelled: ['archived'],
  archived: [],
};

/** 受保护路由：单个活动签到 `/checkin/$activityId`（全端响应式重构版 + 补齐无感在场证据） */
export function CheckinActivityPage() {
  const params = useParams({ strict: false }) as { activityId?: string };
  const activityId = params.activityId ?? '';
  const { canOfficer } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [qrOpen, setQrOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [officerTab, setOfficerTab] = useState<'attendance' | 'presence'>('attendance');
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [checkoutMissingCount, setCheckoutMissingCount] = useState<number | null>(null);

  const detailQuery = useQuery({
    queryKey: checkinKeys.detail(activityId),
    queryFn: () => checkinApi.detail(activityId),
  });
  const activity = detailQuery.data;
  const qrEnabled = (activity?.policy?.methods ?? []).includes('qr');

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

  const duplicateMutation = useMutation({
    mutationFn: () =>
      api.post<{ id: string; title: string; status: string }>(
        `/activities/${encodeURIComponent(activityId)}/duplicate`,
        { copyGroups: true },
      ),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: checkinKeys.listPrefix });
      toast.success('已复制为新活动', `${data.title} · 草稿（时间已后移 7 天）`);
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
      className="inline-flex h-10 items-center gap-1 text-fg-muted transition-colors hover:text-fg sm:h-auto"
    >
      <ArrowLeft className="size-3.5" aria-hidden />
      返回签到
    </Link>
  );

  if (detailQuery.isError) {
    return (
      <PageContainer maxWidth="wide">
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
      </PageContainer>
    );
  }

  if (!activity) {
    return (
      <PageContainer maxWidth="wide">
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
      </PageContainer>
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
  const flow = STATUS_FLOW[activity.status] ?? [];
  const canPublish = activity.status === 'draft' && flow.includes('open');
  const canResume = activity.status === 'paused' && flow.includes('open');
  const canPause = activity.status === 'open' && flow.includes('paused');
  const canArchive = flow.includes('archived');
  const canCancel = flow.includes('cancelled');
  const canDelete = activity.status !== 'cancelled' && activity.status !== 'archived';
  const actionClass = 'h-10 sm:h-9';

  return (
    <PageContainer maxWidth="wide">
      <PageHeader
        title={activity.title}
        breadcrumb={backLink}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone={statusMeta.tone} dot>
              {statusMeta.label}
            </Badge>
            <Badge tone={typeMeta.tone}>{typeMeta.label}</Badge>
            <Badge tone={phaseMeta.tone} dot>
              签到·{phaseMeta.label}
            </Badge>
            {!canOfficer && !dead ? (
              <PresenceStatusBadge activityId={activity.id} />
            ) : null}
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
              <Button
                variant="outline"
                className={actionClass}
                leftIcon={<Share2 className="size-4" />}
                onClick={() => {
                  const text = `【ClassPlus 签到】${activity.title}\n时间：${formatRange(activity.startAt, activity.endAt)}`;
                  void caps.share.text(activity.title, text, window.location.href).then((res) => {
                    if (res.ok && res.message) toast.success(res.message);
                  });
                }}
              >
                分享
              </Button>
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
              {!dead ? (
                <Link
                  to="/screen/$activityId"
                  params={{ activityId: activity.id }}
                  className="hidden pointer-fine:inline-flex"
                >
                  <Button
                    variant="outline"
                    className={actionClass}
                    leftIcon={<Monitor className="size-4" />}
                  >
                    投屏大屏
                  </Button>
                </Link>
              ) : null}
              {!dead ? (
                <Link
                  to="/scan-students"
                  search={{ activityId: activity.id }}
                  className="pointer-fine:hidden"
                >
                  <Button
                    variant="outline"
                    className={actionClass}
                    leftIcon={<ScanLine className="size-4" />}
                  >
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

      {canOfficer ? (
        <>
          <CheckinStatsRow
            stats={activity.stats}
            pending={pendingCount ?? activity.stats?.pending ?? null}
            checkoutMissing={checkoutMissingCount}
            phase={activity.phase}
            risks={risksQuery.data ? risksQuery.data.items.length : null}
          />

          <FilterBar>
            <QuickPills
              aria-label="活动数据视图切换"
              value={officerTab}
              onChange={setOfficerTab}
              options={[
                { value: 'attendance', label: '考勤明细与审批' },
                { value: 'presence', label: '无感在场证据' },
              ]}
            />
          </FilterBar>

          {officerTab === 'attendance' ? (
            <AttendancePanel
              activity={activity}
              canManage={canOfficer}
              onPendingChange={setPendingCount}
              onCheckoutMissingChange={setCheckoutMissingCount}
            />
          ) : (
            <PresenceRosterCard activityId={activity.id} />
          )}
        </>
      ) : (
        <>
          <SelfCheckinPanel activity={activity} />
          <CheckinStatsRow
            stats={activity.stats}
            pending={null}
            checkoutMissing={null}
            risks={null}
          />
        </>
      )}

      <Card padding="sm">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <InfoItem label="应到人数" value={`${activity.stats?.total ?? activity.totalMembers} 人`} />
          <InfoItem label="签到窗口" value={`开始前 ${activity.policy?.windowMin ?? 15} 分钟`} />
          <InfoItem label="签到方式" value={methodsLabel(activity.policy?.methods)} />
          <InfoItem label="单次积分" value={`${activity.scorePolicy?.eventPoints ?? 0} 分`} />
        </div>
        {activity.description ? (
          <p className="mt-3 border-t border-border pt-2.5 text-[12px] leading-relaxed text-fg-muted">
            {activity.description}
          </p>
        ) : null}
        <p className="mt-2 text-[11px] text-fg-subtle">
          最后更新：{formatDateTimeFull(activity.updatedAt)}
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
            void queryClient.invalidateQueries({
              queryKey: checkinKeys.detail(activityId),
              exact: true,
            });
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

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-fg-subtle">
        <span className="inline-flex items-center gap-1">
          <KeyRound className="size-3" aria-hidden />
          二维码由服务端签发，30 秒轮换、限次使用
        </span>
        <span className="inline-flex items-center gap-1">
          <Download className="size-3" aria-hidden />
          导出列：学号 / 姓名 / 状态 / 签到·签退时间 / 方式 / 审批 / 距围栏·精度
        </span>
      </div>
    </PageContainer>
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
