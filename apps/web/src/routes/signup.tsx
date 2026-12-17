import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { useAuth, useClassCode } from '@/lib/auth';
import { NewActivityDialog } from '@/features/checkin/NewActivityDialog';
import { Segmented } from '@/features/signup/Segmented';
import { SignupBoard } from '@/features/signup/SignupBoard';
import { SignupManageView } from '@/features/signup/SignupManageView';
import { useSignupBoard } from '@/features/signup/useSignupBoard';

type Segment = 'signup' | 'manage';

/** 受保护路由：报名 `/signup` */
export function SignupPage() {
  const classCode = useClassCode();
  /**
   * 报名管理（新建活动组、组别编辑、候补处理）是**班委**权限 ——
   * 后端 `signup.controller` 全部是 `@RequireRole('class_officer')`。
   * 原来前端用 `canManage`（班长）判断，学委等委员看不到「管理」分段。
   */
  const { canOfficer, currentWorkspace } = useAuth();
  const toast = useToast();

  const [segment, setSegment] = useState<Segment>('signup');
  const [newActivityOpen, setNewActivityOpen] = useState(false);
  /** 刚建的报名活动：建完直接切到「管理」并选中它，否则它只是列表里的一个草稿 */
  const [createdActivityId, setCreatedActivityId] = useState<string | null>(null);

  // 只为了页头那句「现在能报 N 个组别」；数据与看板共用同一批 query key，不会多发请求
  const board = useSignupBoard(classCode, canOfficer);
  const workspaceName = currentWorkspace?.name ?? '未选择班级';

  const description = !classCode
    ? '未选择班级'
    : segment === 'manage'
      ? `${workspaceName} · 管理：组别、名额、明细`
      : board.openCount > 0
        ? `${workspaceName} · 现在能报 ${board.openCount} 个组别`
        : `${workspaceName} · 暂时没有可报名的`;

  return (
    <div className="space-y-4">
      {/*
        构件 2 · PageStrip：极简页的「头」（设计方案 §四）。
        学生：左「报名」+ 右一行 11px 上下文（能报几个）。
        班委：右侧换成 Segmented，把「报名 / 管理」收进同一行，不再多占一层。
      */}
      <div className="flex min-h-10 flex-wrap items-end justify-between gap-2 border-b border-border pb-2">
        <h1 className="text-[15px] font-semibold text-fg">报名</h1>
        {canOfficer ? (
          <Segmented
            className="w-44"
            value={segment}
            onChange={setSegment}
            options={[
              { value: 'signup', label: board.openCount > 0 ? `报名 ${board.openCount}` : '报名' },
              { value: 'manage', label: '管理' },
            ]}
          />
        ) : (
          <span className="text-[11px] text-fg-subtle">{description}</span>
        )}
      </div>

      {canOfficer && segment === 'manage' ? (
        <div className="flex justify-end">
          <Button leftIcon={<Plus className="size-4" />} onClick={() => setNewActivityOpen(true)}>
            新建报名活动
          </Button>
        </div>
      ) : null}

      {canOfficer && segment === 'manage' ? (
        <SignupManageView classCode={classCode} initialActivityId={createdActivityId} />
      ) : (
        <SignupBoard
          classCode={classCode}
          canManage={canOfficer}
          onCreateActivity={() => setNewActivityOpen(true)}
          onOpenManage={() => setSegment('manage')}
        />
      )}

      {/* 新建报名活动：建完刷新看板，并把下一步说清楚（新建的是草稿，不会立刻出现在列表） */}
      <NewActivityDialog
        open={newActivityOpen}
        onOpenChange={setNewActivityOpen}
        classCode={classCode}
        defaultKind="signup"
        onCreated={(activityId) => {
          board.refetch();
          setCreatedActivityId(activityId);
          /* 直接把人送到管理页，并且已经选中这个新建的草稿 */
          setSegment('manage');
          toast.info(
            '报名活动已建好（草稿）',
            '建好组别后点「发布」，学生才能在「报名」页看到',
          );
        }}
      />
    </div>
  );
}
