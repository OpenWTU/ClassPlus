import { Plus } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { PageContainer } from '@/components/ui/page-kit';
import { Segmented } from '@/features/signup/Segmented';
import { SignupActivityDialog } from '@/features/signup/SignupActivityDialog';
import { SignupManageView } from '@/features/signup/SignupManageView';
import { SignupStudentView } from '@/features/signup/SignupStudentView';
import { useAuth, useClassCode } from '@/lib/auth';

type ViewMode = 'participate' | 'manage';

/**
 * `/signup` —— 活动报名与管理主页面（按活动组织）：
 * - 普通成员：直接进入「参与报名」，按活动选择、浏览组别、一键报名/取消、看名单；
 * - 班委及以上：可在「参与报名」与「管理活动」之间一键切换，且页头随时可「新建活动」。
 */
export function SignupPage() {
  const { canOfficer } = useAuth();
  const classCode = useClassCode();

  const [mode, setMode] = useState<ViewMode>('participate');
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const activeMode: ViewMode = canOfficer ? mode : 'participate';

  if (!classCode) {
    return (
      <PageContainer>
        <PageHeader title="活动报名" description="请先在左上角选择一个班级工作区" />
        <EmptyState
          title="尚未选择班级"
          description="选择班级后即可浏览本班开放报名的活动与组别。"
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="活动报名"
        description={
          activeMode === 'manage'
            ? '创建、编辑、发布、复制或删除报名活动，管理组别与报名名单'
            : '按活动选择浏览组别，一键报名、候补或取消'
        }
        actions={
          canOfficer ? (
            <div className="flex flex-wrap items-center gap-2">
              <Segmented<ViewMode>
                value={activeMode}
                onChange={setMode}
                className="w-48"
                options={[
                  { value: 'participate', label: '参与报名' },
                  { value: 'manage', label: '管理活动' },
                ]}
              />
              <Button
                size="sm"
                leftIcon={<Plus className="size-4" />}
                onClick={() => setCreateOpen(true)}
              >
                新建活动
              </Button>
            </div>
          ) : undefined
        }
      />

      {activeMode === 'manage' ? (
        <SignupManageView
          classCode={classCode}
          selectedActivityId={selectedActivityId}
          onSelectActivity={setSelectedActivityId}
          onOpenCreate={() => setCreateOpen(true)}
        />
      ) : (
        <SignupStudentView
          classCode={classCode}
          selectedActivityId={selectedActivityId}
          onSelectActivity={setSelectedActivityId}
          canOfficer={canOfficer}
          onOpenCreate={() => setCreateOpen(true)}
        />
      )}

      {canOfficer ? (
        <SignupActivityDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          classCode={classCode}
          onSaved={(created) => {
            setSelectedActivityId(created.id);
            setMode(created.status === 'open' ? 'participate' : 'manage');
          }}
        />
      ) : null}
    </PageContainer>
  );
}
