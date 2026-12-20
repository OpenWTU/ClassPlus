import { useQuery } from '@tanstack/react-query';
import { Building2, ChevronDown, ChevronRight, FolderTree, Users } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Dialog, EmptyState, SkeletonRows } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface OrgUnitNode {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  type: string;
  path: string;
  children: OrgUnitNode[];
}

interface ClassDirectoryItem {
  code: string;
  name: string;
  memberCount: number;
  role: string;
}

const TYPE_LABEL: Record<string, string> = {
  school: '学校',
  college: '学院',
  grade: '年级',
  major: '专业',
  class: '班级',
};

function OrgNodeRow({ node, depth = 0 }: { node: OrgUnitNode; depth?: number }) {
  const [expanded, setExpanded] = useState(depth < 2);
  const hasChildren = node.children.length > 0;

  return (
    <li>
      <div
        className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface-hover"
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex size-5 shrink-0 items-center justify-center rounded text-fg-muted hover:text-fg"
            aria-label={expanded ? '折叠' : '展开'}
          >
            {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
        ) : (
          <span className="size-5 shrink-0" />
        )}
        <Building2 className="size-3.5 shrink-0 text-brand" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">{node.name}</span>
        <Badge tone="neutral">{TYPE_LABEL[node.type] ?? node.type}</Badge>
        <span className="hidden text-[11px] text-fg-subtle sm:inline">{node.code}</span>
      </div>
      {hasChildren && expanded ? (
        <ul className="space-y-0.5">
          {node.children.map((child) => (
            <OrgNodeRow key={child.id} node={child} depth={depth + 1} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * 组织架构树与班级目录弹窗：
 * 补齐后端已实现但前端缺失的 `GET /identity/org-units` 与 `GET /identity/classes`。
 */
export function OrgTreeDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<'tree' | 'classes'>('tree');

  const orgQ = useQuery({
    queryKey: ['identity', 'org-units'],
    queryFn: () => api.get<OrgUnitNode[]>('/identity/org-units'),
    enabled: open,
  });

  const classesQ = useQuery({
    queryKey: ['identity', 'classes'],
    queryFn: () => api.get<ClassDirectoryItem[]>('/identity/classes'),
    enabled: open,
  });

  const nodes = orgQ.data ?? [];
  const classes = classesQ.data ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => { if (!v) onClose(); }}
      title="组织架构与班级目录"
      description="查看学校 / 学院 / 年级 / 班级层级关系以及你所在的班级列表"
      size="lg"
      footer={
        <Button variant="outline" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={tab === 'tree' ? 'primary' : 'outline'}
            onClick={() => setTab('tree')}
          >
            <FolderTree className="size-3.5" aria-hidden />
            组织架构树
          </Button>
          <Button
            size="sm"
            variant={tab === 'classes' ? 'primary' : 'outline'}
            onClick={() => setTab('classes')}
          >
            <Users className="size-3.5" aria-hidden />
            我的班级（{classes.length}）
          </Button>
        </div>

        {tab === 'tree' ? (
          orgQ.isLoading ? (
            <SkeletonRows rows={5} />
          ) : orgQ.isError ? (
            <p className="text-[13px] text-danger">{errorMessage(orgQ.error)}</p>
          ) : nodes.length === 0 ? (
            <EmptyState title="暂无组织架构数据" description="当前系统未配置院系层级节点。" />
          ) : (
            <ul className="max-h-[55vh] space-y-0.5 overflow-y-auto rounded-xl border border-border bg-surface-2 p-2">
              {nodes.map((node) => (
                <OrgNodeRow key={node.id} node={node} />
              ))}
            </ul>
          )
        ) : classesQ.isLoading ? (
          <SkeletonRows rows={4} />
        ) : classesQ.isError ? (
          <p className="text-[13px] text-danger">{errorMessage(classesQ.error)}</p>
        ) : classes.length === 0 ? (
          <EmptyState title="暂未加入班级" description="当前账号没有绑定班级身份。" />
        ) : (
          <ul className="max-h-[55vh] divide-y divide-border overflow-y-auto rounded-xl border border-border bg-surface">
            {classes.map((cls) => (
              <li key={cls.code} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[13.5px] font-medium text-fg">{cls.name}</p>
                  <p className="text-[12px] text-fg-subtle">
                    代码：{cls.code} · 成员 {cls.memberCount} 人
                  </p>
                </div>
                <Badge tone="brand">{cls.role}</Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
