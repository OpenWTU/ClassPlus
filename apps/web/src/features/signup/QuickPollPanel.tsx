import { BarChart3, Share2, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Progress, useToast } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { caps } from '@/lib/capability';
import { signupApi } from './api';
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
    desc: '单选统计大家最方便的班会时段（0 库表迁移，复用报名互斥组）',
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

export interface QuickPollPanelProps {
  classCode: string | null;
  canOfficer: boolean;
  /** 当前展示的活动与组别（用于实时占比条 + 分享到群） */
  activeTitle?: string;
  activeGroups?: GroupRow[];
  onCreatedPoll?: (activityId: string) => void;
}

/**
 * 轻量班级快捷投票 / 收集面板（零数据库迁移，复用现有 Signup 互斥组别）。
 */
export function QuickPollPanel({
  classCode,
  canOfficer,
  activeTitle,
  activeGroups = [],
  onCreatedPoll,
}: QuickPollPanelProps) {
  const toast = useToast();
  const [creatingId, setCreatingId] = useState<string | null>(null);

  const totalVotes = activeGroups.reduce((sum, g) => sum + (g.confirmed ?? 0), 0);

  async function launchTemplate(tpl: PollTemplate) {
    if (!classCode || creatingId) return;
    setCreatingId(tpl.id);
    try {
      const now = new Date();
      const end = new Date(now.getTime() + 72 * 60 * 60 * 1000);
      const created = await api.post<{ id: string }>('/activities', {
        classCode,
        title: tpl.title,
        type: 'event',
        startAt: now.toISOString(),
        endAt: end.toISOString(),
        checkinEnabled: false,
        description: tpl.desc,
      });
      const activityId = String(created.id);
      for (let i = 0; i < tpl.options.length; i += 1) {
        await signupApi.createGroup(activityId, {
          name: tpl.options[i],
          capacity: 200,
          mode: 'M1',
          mutexKey: `poll_${tpl.id}`,
          sortOrder: i + 1,
        });
      }
      await api.patch(`/activities/${encodeURIComponent(activityId)}/status`, { status: 'open' });
      toast.success(`快捷投票「${tpl.title}」已发布`, '同学现在可以直接投票并查看实时占比');
      onCreatedPoll?.(activityId);
    } catch (err) {
      toast.error(errorMessage(err, '创建快捷投票失败'));
    } finally {
      setCreatingId(null);
    }
  }

  async function shareLivePoll() {
    if (!activeTitle || activeGroups.length === 0) return;
    const lines = [
      `【班级投票统计】${activeTitle}`,
      `当前累计投票：${totalVotes} 票`,
      ...activeGroups.map((g) => {
        const count = g.confirmed ?? 0;
        const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
        return `· ${g.name}：${count} 票 (${pct}%)`;
      }),
    ];
    const res = await caps.share.text(activeTitle, lines.join('\n'), window.location.href);
    if (res.ok && res.message) toast.success(res.message);
  }

  if (!canOfficer && activeGroups.length === 0) return null;

  return (
    <Card className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 className="size-4 text-[var(--cp-brand)]" />
          <span className="text-sm font-medium">轻量投票与实时占比</span>
          <Badge tone="neutral">复用互斥报名组</Badge>
        </div>
        {activeTitle && activeGroups.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            leftIcon={<Share2 className="size-3.5" />}
            onClick={shareLivePoll}
          >
            分享统计到班级群
          </Button>
        ) : null}
      </div>

      {activeTitle && activeGroups.length > 0 ? (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-xs text-[var(--cp-text-muted)]">
            <span className="font-medium text-[var(--cp-text)]">{activeTitle}</span>
            <span className="tabular-nums">累计 {totalVotes} 人已选</span>
          </div>
          <div className="space-y-2">
            {activeGroups.map((g) => {
              const count = g.confirmed ?? 0;
              const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
              return (
                <div key={g.id} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span>{g.name}</span>
                    <span className="tabular-nums text-[var(--cp-text-muted)]">
                      {count} 票 · {pct}%
                    </span>
                  </div>
                  <Progress value={pct} />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {canOfficer ? (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--cp-text-muted)]">
            <Sparkles className="size-3.5" />
            班委一键发起快捷投票模板
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {POLL_TEMPLATES.map((tpl) => (
              <div
                key={tpl.id}
                className="flex flex-col justify-between gap-2 rounded-lg border border-[var(--cp-border)] bg-[var(--cp-bg-subtle)] p-3"
              >
                <div className="space-y-1">
                  <div className="text-xs font-medium">{tpl.title}</div>
                  <div className="text-[11px] text-[var(--cp-text-muted)]">
                    {tpl.options.join(' / ')}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!classCode || creatingId !== null}
                  onClick={() => launchTemplate(tpl)}
                >
                  {creatingId === tpl.id ? '发布中...' : '一键发起'}
                </Button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
