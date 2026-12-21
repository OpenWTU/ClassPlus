import { useQuery } from '@tanstack/react-query';
import { Building2, ChevronDown, ChevronRight, FolderTree, Search, Users, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge, Button, Dialog, EmptyState, InlineNotice, Input, SkeletonRows } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { roleLabel } from './types';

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

function filterOrgNodes(nodes: OrgUnitNode[], keyword: string): OrgUnitNode[] {
  const q = keyword.trim().toLowerCase();
  if (!q) return nodes;
  const out: OrgUnitNode[] = [];
  for (const node of nodes) {
    const matchedChildren = filterOrgNodes(node.children, q);
    const selfMatched =
      node.name.toLowerCase().includes(q) ||
      node.code.toLowerCase().includes(q) ||
      (TYPE_LABEL[node.type] ?? node.type).toLowerCase().includes(q);
    if (selfMatched || matchedChildren.length > 0) {
      out.push({
        ...node,
        children: selfMatched ? node.children : matchedChildren,
      });
    }
  }
  return out;
}

function OrgNodeRow({
  node,
  depth = 0,
  forceExpand = false,
}: {
  node: OrgUnitNode;
  depth?: number;
  forceExpand?: boolean;
}) {
  const [expanded, setExpanded] = useState(depth < 2);
  const hasChildren = node.children.length > 0;
  const isExpanded = forceExpand || expanded;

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
            aria-label={isExpanded ? '折叠' : '展开'}
          >
            {isExpanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
        ) : (
          <span className="size-5 shrink-0" />
        )}
        <Building2 className="size-3.5 shrink-0 text-brand" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">{node.name}</span>
        <Badge tone="neutral" size="sm">
          {TYPE_LABEL[node.type] ?? node.type}
        </Badge>
        <span className="hidden font-mono text-[11px] text-fg-subtle sm:inline">{node.code}</span>
      </div>
      {hasChildren && isExpanded ? (
        <ul className="space-y-0.5">
          {node.children.map((child) => (
            <OrgNodeRow key={child.id} node={child} depth={depth + 1} forceExpand={forceExpand} />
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
  const [keyword, setKeyword] = useState('');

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

  const nodes = useMemo(() => orgQ.data ?? [], [orgQ.data]);
  const classes = useMemo(() => classesQ.data ?? [], [classesQ.data]);

  const trimmed = keyword.trim();
  const filteredNodes = useMemo(() => filterOrgNodes(nodes, trimmed), [nodes, trimmed]);
  const filteredClasses = useMemo(() => {
    if (!trimmed) return classes;
    const q = trimmed.toLowerCase();
    return classes.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        roleLabel(c.role).toLowerCase().includes(q),
    );
  }, [classes, trimmed]);

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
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
        <div className="flex flex-wrap items-center gap-2">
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
          <div className="relative min-w-[180px] flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle"
              aria-hidden
            />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={tab === 'tree' ? '搜索学院、专业、班级或代码…' : '搜索班级名称或代码…'}
              className="h-8 pr-7 pl-8 text-[12.5px]"
              aria-label="搜索组织或班级"
            />
            {keyword ? (
              <button
                type="button"
                onClick={() => setKeyword('')}
                aria-label="清空搜索"
                className="absolute top-1/2 right-1.5 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded text-fg-subtle hover:bg-surface-hover hover:text-fg"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>
        </div>

        {tab === 'tree' ? (
          orgQ.isLoading ? (
            <SkeletonRows rows={5} />
          ) : orgQ.isError ? (
            <InlineNotice tone="danger" title="加载组织架构失败">{errorMessage(orgQ.error)}</InlineNotice>
          ) : nodes.length === 0 ? (
            <EmptyState title="暂无组织架构数据" description="当前系统未配置院系层级节点。" />
          ) : filteredNodes.length === 0 ? (
            <EmptyState title="没有匹配的节点" description={`未找到包含「${trimmed}」的组织节点。`} />
          ) : (
            <ul className="max-h-[55vh] space-y-0.5 overflow-y-auto rounded-xl border border-border bg-surface-2 p-2">
              {filteredNodes.map((node) => (
                <OrgNodeRow key={node.id} node={node} forceExpand={Boolean(trimmed)} />
              ))}
            </ul>
          )
        ) : classesQ.isLoading ? (
          <SkeletonRows rows={4} />
        ) : classesQ.isError ? (
          <InlineNotice tone="danger" title="加载班级目录失败">{errorMessage(classesQ.error)}</InlineNotice>
        ) : classes.length === 0 ? (
          <EmptyState title="暂未加入班级" description="当前账号没有绑定班级身份。" />
        ) : filteredClasses.length === 0 ? (
          <EmptyState title="没有匹配的班级" description={`未找到包含「${trimmed}」的班级。`} />
        ) : (
          <ul className="max-h-[55vh] divide-y divide-border overflow-y-auto rounded-xl border border-border bg-surface">
            {filteredClasses.map((cls) => (
              <li key={cls.code} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[13.5px] font-medium text-fg">{cls.name}</p>
                  <p className="text-[12px] text-fg-subtle">
                    代码：<span className="font-mono">{cls.code}</span> · 成员 {cls.memberCount} 人
                  </p>
                </div>
                <Badge tone="brand">{roleLabel(cls.role)}</Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
