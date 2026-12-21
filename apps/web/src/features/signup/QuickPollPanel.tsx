import { useQueryClient } from '@tanstack/react-query';
import { BarChart3, Share2, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Progress, useToast } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { caps } from '@/lib/capability';
import { signupApi } from './api';
import { invalidateSignupAll } from './keys';
import type { GroupRow } from './types';

interface PollTemplate {
  id: string;
  title: string;
  desc: string;
  options: string[];
}

const POLL_TEMPLATES: PollTemplate[] = [
  {
    id: 'meeting-time',
    title: '本周班会时间投票',
    desc: '单选统计大家最方便的班会时段',
    options: ['周三晚上 19:00', '周四晚上 19:00', '周五下午 16:00', '周日晚上 19:30'],
  },
  {
    id: 'outing-plan',
    title: '班级团建 / 秋游方案投票',
    desc: '快速收集班级团建意向方案与实时占比',
    options: ['郊游露营烧烤', '桌游轰趴馆', '博物馆/科技馆研学', '校内趣味运动会'],
  },
  {
    id: 'dinner-count',
    title: '班级聚餐意向统计',
    desc: '统计参与人数及忌口偏好',
    options: ['参加（无忌口）', '参加（清真/素食/微辣）', '时间冲突暂不参加'],
  },
];

export interface QuickPollBarProps {
  title: string;
  groups: GroupRow[];
}

/** 单活动的实时投票占比条（当活动各组别互斥时自动展示） */
export function LivePollBreakdown({ title, groups }: QuickPollBarProps) {
  const toast = useToast();
  const totalVotes = groups.reduce((sum, g) => sum + (g.confirmed ?? 0), 0);

  async function shareLivePoll() {
    if (groups.length === 0) return;
    const lines = [
      `【班级投票统计】${title}`,
      `当前累计投票：${totalVotes} 票`,
      ...groups.map((g) => {
        const count = g.confirmed ?? 0;
        const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
        return `· ${g.name}：${count} 票 (${pct}%)`;
      }),
    ];
    const res = await caps.share.text(title, lines.join('\n'), window.location.href);
    if (res.ok && res.message) toast.success(res.message);
  }

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 className="size-4 text-brand" aria-hidden />
          <span className="text-[13.5px] font-medium text-fg">实时投票占比</span>
          <Badge tone="neutral">累计 {totalVotes} 票</Badge>
        </div>
        <Button
          size="sm"
          variant="outline"
          leftIcon={<Share2 className="size-3.5" />}
          onClick={shareLivePoll}
        >
          分享统计
        </Button>
      </div>
      <div className="space-y-2">
        {groups.map((g) => {
          const count = g.confirmed ?? 0;
          const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
          return (
            <div key={g.id} className="space-y-1">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-fg">{g.name}</span>
                <span className="tabular-nums text-fg-muted">
                  {count} 票 · {pct}%
                </span>
              </div>
              <Progress value={pct} max={100} size="sm" />
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export interface QuickPollPanelProps {
  classCode: string | null;
  onCreatedPoll?: (activityId: string) => void;
}

/**
 * 班委一键发起快捷投票模板（一步原子创建活动 + 互斥选项组 + 立即发布）。
 */
export function QuickPollPanel({ classCode, onCreatedPoll }: QuickPollPanelProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [creatingId, setCreatingId] = useState<string | null>(null);

  async function launchTemplate(tpl: PollTemplate) {
    if (!classCode || creatingId) return;
    setCreatingId(tpl.id);
    try {
      const now = new Date();
      const end = new Date(now.getTime() + 72 * 60 * 60 * 1000);
      const created = await signupApi.createActivity({
        classCode,
        title: tpl.title,
        description: tpl.desc,
        startAt: now.toISOString(),
        endAt: end.toISOString(),
        signupMaxGroups: 1,
        publishNow: true,
        groups: tpl.options.map((name, idx) => ({
          name,
          capacity: 200,
          mode: 'M1',
          allowWaitlist: false,
          mutexKey: `poll_${tpl.id}`,
          sortOrder: idx + 1,
        })),
      });
      invalidateSignupAll(queryClient, created.id);
      toast.success(`快捷投票「${tpl.title}」已发布`, '同学现在可以直接选择并查看实时占比');
      onCreatedPoll?.(created.id);
    } catch (err) {
      toast.error(errorMessage(err, '创建快捷投票失败'));
    } finally {
      setCreatingId(null);
    }
  }

  return (
    <Card className="space-y-3 p-4">
      <div className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
        <Sparkles className="size-4 text-brand" aria-hidden />
        <span>快捷投票模板</span>
        <span className="text-[11.5px] font-normal text-fg-muted">
          点击即可一键创建并发布单选投票
        </span>
      </div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        {POLL_TEMPLATES.map((tpl) => (
          <div
            key={tpl.id}
            className="flex flex-col justify-between gap-2.5 rounded-[10px] border border-border bg-surface-2 p-3"
          >
            <div className="space-y-1">
              <div className="text-[13px] font-medium text-fg">{tpl.title}</div>
              <div className="text-[11.5px] leading-relaxed text-fg-muted">
                {tpl.options.join(' / ')}
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={!classCode || creatingId !== null}
              loading={creatingId === tpl.id}
              onClick={() => void launchTemplate(tpl)}
            >
              一键发起
            </Button>
          </div>
        ))}
      </div>
    </Card>
  );
}
