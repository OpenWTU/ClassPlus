import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Award,
  Building2,
  Download,
  Printer,
  Share2,
  TrendingUp,
} from 'lucide-react';
import { useState } from 'react';
import {
  Badge,
  Button,
  Card,
  InlineNotice,
  Progress,
  QuickPills,
  SectionBlock,
  Skeleton,
  useToast,
} from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { caps } from '@/lib/capability';

interface DigestDailyPoint {
  date: string;
  activities: number;
  checked: number;
  due: number;
  rate: number;
  risks: number;
}

interface DigestLowAttendanceAlert {
  sno: string;
  name: string;
  attended: number;
  due: number;
  rate: number;
}

interface DigestScoreEarner {
  sno: string;
  name: string;
  delta: number;
}

interface ClassDigestResponse {
  classCode: string;
  days: number;
  windowStart: string;
  windowEnd: string;
  activitiesCount: number;
  totalMembers: number;
  dueTotal: number;
  checkedTotal: number;
  attendanceRate: number;
  lateCount: number;
  leaveCount: number;
  absentCount: number;
  riskCount: number;
  scoreDeltaNet: number;
  scorePositiveTotal: number;
  scoreNegativeTotal: number;
  lowAttendanceAlerts: DigestLowAttendanceAlert[];
  topScoreEarners: DigestScoreEarner[];
  dailyTrend: DigestDailyPoint[];
}

interface CrossClassItem {
  classCode: string;
  className: string;
  totalMembers: number;
  activitiesTotal: number;
  activitiesActive: number;
  todayRecords: number;
  todayRisks: number;
  pendingReview: number;
  pendingLeaves: number;
  attendanceRate: number;
}

interface CrossClassResponse {
  classes: CrossClassItem[];
  summary: {
    classCount: number;
    totalMembers: number;
    activitiesActive: number;
    todayRisks: number;
    pendingReview: number;
    pendingLeaves: number;
    avgAttendanceRate: number;
  };
}

function pct(rate: number): string {
  return `${Math.round(rate * 1000) / 10}%`;
}

function csvCell(v: string | number): string {
  const s = String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function downloadDigestCsv(d: ClassDigestResponse) {
  const lines: string[] = [
    ['班级代码', '统计周期(天)', '考勤场次', '应到人次', '实到人次', '出勤率', '迟到', '请假', '缺勤', '风险数', '净积分变动'].map(csvCell).join(','),
    [
      d.classCode,
      d.days,
      d.activitiesCount,
      d.dueTotal,
      d.checkedTotal,
      pct(d.attendanceRate),
      d.lateCount,
      d.leaveCount,
      d.absentCount,
      d.riskCount,
      d.scoreDeltaNet,
    ]
      .map(csvCell)
      .join(','),
    '',
    ['日期', '活动数', '实到', '应到', '出勤率', '风险数'].map(csvCell).join(','),
    ...d.dailyTrend.map((pt) =>
      [pt.date, pt.activities, pt.checked, pt.due, pct(pt.rate), pt.risks].map(csvCell).join(','),
    ),
    '',
    ['低出勤预警学号', '姓名', '已到场次', '应到场次', '个人出勤率'].map(csvCell).join(','),
    ...d.lowAttendanceAlerts.map((a) =>
      [a.sno, a.name, a.attended, a.due, pct(a.rate)].map(csvCell).join(','),
    ),
  ];
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ClassPlus_${d.classCode}_${d.days}d_digest.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface OverviewDigestSectionProps {
  classCode: string | null;
  onSelectClass?: (code: string) => void;
}

/**
 * 周期复盘报告（7 / 30 / 90 天） + 跨班 / 辅导员聚合驾驶舱。
 */
export function OverviewDigestSection({ classCode, onSelectClass }: OverviewDigestSectionProps) {
  const toast = useToast();
  const [days, setDays] = useState<'7' | '30' | '90'>('7');

  const digestQuery = useQuery({
    queryKey: ['overview', 'digest', classCode, days],
    queryFn: () =>
      api.get<ClassDigestResponse>('/overview/digest', {
        query: { classCode: classCode ?? undefined, days },
      }),
    enabled: Boolean(classCode),
    staleTime: 60_000,
  });

  const crossQuery = useQuery({
    queryKey: ['overview', 'cross-class'],
    queryFn: () => api.get<CrossClassResponse>('/overview/cross-class'),
    staleTime: 60_000,
  });

  const digest = digestQuery.data;
  const cross = crossQuery.data;

  async function handleShareSummary() {
    if (!digest) return;
    const text = [
      `【ClassPlus ${digest.classCode} 近 ${digest.days} 天复盘】`,
      `· 考勤场次：${digest.activitiesCount} 场，综合出勤率 ${pct(digest.attendanceRate)}（实到 ${digest.checkedTotal}/${digest.dueTotal}）`,
      `· 迟到 ${digest.lateCount} 次 · 请假 ${digest.leaveCount} 次 · 缺勤 ${digest.absentCount} 次 · 风险 ${digest.riskCount} 条`,
      `· 班级积分净变动：${digest.scoreDeltaNet >= 0 ? `+${digest.scoreDeltaNet}` : digest.scoreDeltaNet}`,
      digest.lowAttendanceAlerts.length > 0
        ? `· 需关注（出勤<80%）：${digest.lowAttendanceAlerts.slice(0, 5).map((a) => `${a.name}(${pct(a.rate)})`).join('、')}`
        : '· 全班出勤状态良好，无低出勤预警。',
    ].join('\n');
    const res = await caps.share.text(`${digest.classCode} 周期复盘报告`, text);
    if (res.ok && res.message) toast.success(res.message);
  }

  return (
    <div className="space-y-6">
      <SectionBlock
        title="周期复盘报告"
        description="按 7 / 30 / 90 天汇总出勤率、低出勤预警、积分排行与每日趋势，支持一键导出 CSV 或打印"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <QuickPills
              aria-label="复盘周期选择"
              value={days}
              onChange={(v) => setDays(v as '7' | '30' | '90')}
              options={[
                { value: '7', label: '近 7 天' },
                { value: '30', label: '近 30 天' },
                { value: '90', label: '近 90 天' },
              ]}
            />
            {digest ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  leftIcon={<Download className="size-3.5" />}
                  onClick={() => {
                    downloadDigestCsv(digest);
                    toast.success('复盘 CSV 已开始下载');
                  }}
                >
                  导出 CSV
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  leftIcon={<Share2 className="size-3.5" />}
                  onClick={handleShareSummary}
                >
                  分享简报
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  leftIcon={<Printer className="size-3.5" />}
                  onClick={() => window.print()}
                >
                  打印
                </Button>
              </>
            ) : null}
          </div>
        }
      >
        {digestQuery.isPending ? (
          <Card className="p-4 space-y-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
          </Card>
        ) : digestQuery.isError ? (
          <InlineNotice tone="danger" title="加载周期复盘失败">
            {errorMessage(digestQuery.error, '请稍后重试')}
          </InlineNotice>
        ) : digest ? (
          <div className="space-y-4">
            <div className="grid grid-cols-[repeat(auto-fit,minmax(0,1fr))] gap-3 sm:grid-cols-4">
              <Card className="p-3.5">
                <div className="text-xs text-[var(--cp-text-muted)]">周期综合出勤率</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums">
                  {pct(digest.attendanceRate)}
                </div>
                <div className="mt-1 text-xs text-[var(--cp-text-muted)]">
                  {digest.checkedTotal} / {digest.dueTotal} 人次（{digest.activitiesCount} 场）
                </div>
              </Card>
              <Card className="p-3.5">
                <div className="text-xs text-[var(--cp-text-muted)]">考勤异常分布</div>
                <div className="mt-1 text-lg font-semibold tabular-nums">
                  迟到 {digest.lateCount} · 请假 {digest.leaveCount}
                </div>
                <div className="mt-1 text-xs text-[var(--cp-text-muted)]">
                  缺勤 {digest.absentCount} 人次 · 风险 {digest.riskCount} 条
                </div>
              </Card>
              <Card className="p-3.5">
                <div className="text-xs text-[var(--cp-text-muted)]">积分净变动</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums">
                  {digest.scoreDeltaNet >= 0 ? `+${digest.scoreDeltaNet}` : digest.scoreDeltaNet}
                </div>
                <div className="mt-1 text-xs text-[var(--cp-text-muted)]">
                  加分 +{digest.scorePositiveTotal} / 扣分 {digest.scoreNegativeTotal}
                </div>
              </Card>
              <Card className="p-3.5">
                <div className="text-xs text-[var(--cp-text-muted)]">低出勤预警（&lt;80%）</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums">
                  {digest.lowAttendanceAlerts.length} 人
                </div>
                <div className="mt-1 text-xs text-[var(--cp-text-muted)]">
                  在册 {digest.totalMembers} 人
                </div>
              </Card>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Card className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-sm font-medium">
                    <AlertTriangle className="size-4 text-amber-500" />
                    低出勤预警名单
                  </div>
                  <Badge tone={digest.lowAttendanceAlerts.length > 0 ? 'warning' : 'success'}>
                    {digest.lowAttendanceAlerts.length} 人
                  </Badge>
                </div>
                {digest.lowAttendanceAlerts.length === 0 ? (
                  <p className="text-xs text-[var(--cp-text-muted)]">
                    近 {digest.days} 天内没有个人出勤率低于 80% 的同学。
                  </p>
                ) : (
                  <div className="space-y-2">
                    {digest.lowAttendanceAlerts.map((item) => (
                      <div key={item.sno} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium">
                            {item.name}{' '}
                            <span className="text-[var(--cp-text-muted)]">{item.sno}</span>
                          </span>
                          <span className="tabular-nums text-amber-600 dark:text-amber-400">
                            {item.attended}/{item.due} ({pct(item.rate)})
                          </span>
                        </div>
                        <Progress value={Math.round(item.rate * 100)} />
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-sm font-medium">
                    <Award className="size-4 text-emerald-500" />
                    周期积分之星 Top 5
                  </div>
                  <TrendingUp className="size-4 text-[var(--cp-text-muted)]" />
                </div>
                {digest.topScoreEarners.length === 0 ? (
                  <p className="text-xs text-[var(--cp-text-muted)]">
                    近 {digest.days} 天暂无正向积分记录。
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--cp-border)]">
                    {digest.topScoreEarners.map((earner, idx) => (
                      <div
                        key={earner.sno}
                        className="flex items-center justify-between py-2 text-xs first:pt-0 last:pb-0"
                      >
                        <div className="flex items-center gap-2">
                          <Badge tone={idx === 0 ? 'brand' : 'neutral'}>#{idx + 1}</Badge>
                          <span className="font-medium">{earner.name}</span>
                          <span className="text-[var(--cp-text-muted)]">{earner.sno}</span>
                        </div>
                        <span className="font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                          +{earner.delta}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          </div>
        ) : null}
      </SectionBlock>

      {cross && cross.classes.length >= 2 ? (
        <SectionBlock
          title="跨班 / 辅导员驾驶舱"
          description={`当前账号共管理 ${cross.summary.classCount} 个班级，总计 ${cross.summary.totalMembers} 人，平均出勤率 ${pct(cross.summary.avgAttendanceRate)}`}
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {cross.classes.map((cls) => (
              <Card
                key={cls.classCode}
                className="p-4 space-y-3 transition-colors hover:border-[var(--cp-brand)]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium truncate">
                      <Building2 className="size-4 shrink-0 text-[var(--cp-brand)]" />
                      <span className="truncate">{cls.className}</span>
                    </div>
                    <div className="text-xs text-[var(--cp-text-muted)]">
                      {cls.classCode} · {cls.totalMembers} 人
                    </div>
                  </div>
                  <Badge tone={cls.attendanceRate >= 0.85 ? 'success' : 'warning'}>
                    出勤 {pct(cls.attendanceRate)}
                  </Badge>
                </div>
                <Progress value={Math.round(cls.attendanceRate * 100)} />
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--cp-text-muted)]">
                  <span>进行中 {cls.activitiesActive}</span>
                  <span>待审签 {cls.pendingReview}</span>
                  <span>待批假 {cls.pendingLeaves}</span>
                  <span>今日风险 {cls.todayRisks}</span>
                </div>
                {onSelectClass && cls.classCode !== classCode ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full"
                    onClick={() => onSelectClass(cls.classCode)}
                  >
                    切换查看该班
                  </Button>
                ) : null}
              </Card>
            ))}
          </div>
        </SectionBlock>
      ) : null}
    </div>
  );
}
