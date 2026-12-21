import { Plus } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Button, PageContainer, QuickPills, useToast } from '@/components/ui';
import { NewActivityDialog } from '@/features/checkin/NewActivityDialog';
import { QuickPollPanel } from '@/features/signup/QuickPollPanel';
import { SignupBoard } from '@/features/signup/SignupBoard';
import { SignupManageView } from '@/features/signup/SignupManageView';
import { useSignupBoard } from '@/features/signup/useSignupBoard';
import { useAuth, useClassCode } from '@/lib/auth';

type Segment = 'signup' | 'manage';

/** 受保护路由：报名 `/signup`（全端响应式重构版） */
export function SignupPage() {
  const classCode = useClassCode();
  const { canOfficer, currentWorkspace } = useAuth();
  const toast = useToast();

  const [segment, setSegment] = useState<Segment>('signup');
  const [newActivityOpen, setNewActivityOpen] = useState(false);
  const [createdActivityId, setCreatedActivityId] = useState<string | null>(null);

  const board = useSignupBoard(classCode, canOfficer);
  const workspaceName = currentWorkspace?.name ?? '未选择班级';

  const description = !classCode
    ? '未选择班级'
    : segment === 'manage'
      ? `${workspaceName} · 管理组别、名额与候补明细`
      : board.openCount > 0
        ? `${workspaceName} · 当前有 ${board.openCount} 个组别开放报名`
        : `${workspaceName} · 暂时没有开放报名的活动`;

  return (
    <PageContainer>
      <PageHeader
        title="报名"
        description={description}
        actions={
          canOfficer ? (
            <div className="flex flex-wrap items-center gap-2">
              <QuickPills
                aria-label="报名视图切换"
                value={segment}
                onChange={setSegment}
                options={[
                  {
                    value: 'signup',
                    label: '参与报名',
                    count: board.openCount > 0 ? board.openCount : undefined,
                  },
                  { value: 'manage', label: '管理活动' },
                ]}
              />
              {segment === 'manage' ? (
                <Button
                  size="sm"
                  leftIcon={<Plus className="size-3.5" />}
                  onClick={() => setNewActivityOpen(true)}
                >
                  新建报名活动
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      />

      <QuickPollPanel
        classCode={classCode}
        canOfficer={canOfficer}
        onCreatedPoll={(activityId) => {
          board.refetch();
          setCreatedActivityId(activityId);
        }}
      />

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

      <NewActivityDialog
        open={newActivityOpen}
        onOpenChange={setNewActivityOpen}
        classCode={classCode}
        defaultKind="signup"
        onCreated={(activityId) => {
          board.refetch();
          setCreatedActivityId(activityId);
          setSegment('manage');
          toast.info(
            '报名活动已建好（草稿）',
            '建好组别后点「发布」，学生才能在「报名」页看到',
          );
        }}
      />
    </PageContainer>
  );
}
