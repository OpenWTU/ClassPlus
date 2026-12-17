# ClassPlus Web · 前端基座

> 本目录的前端基座（设计系统 + 路由 + 认证 + 外壳）已完成。业务页面由其他 agent 在
> `src/routes/` 中实现，**不要改动本文件描述的接口约定**。

## 命令

```bash
cd apps/web
npx tsc --noEmit      # 类型检查（必须通过）
npx vite build        # 生产构建（必须通过）
npx vite              # 开发：http://127.0.0.1:5173 ，/api 代理到 127.0.0.1:3100
```

## 目录结构

```
apps/web/
├─ index.html                # 主题预热脚本（防暗色闪白）
├─ vite.config.ts            # react + tailwindcss 插件，@ → src，/api → 127.0.0.1:3100
├─ tsconfig.json             # strict / jsx react-jsx / paths @/*
└─ src/
   ├─ main.tsx               # Theme → Query → Toast → Auth → Router（顺序不可改）
   ├─ router.tsx             # 路由表（文件名与 URL 一一对应）
   ├─ styles.css             # Tailwind v4 @theme + 设计 token + .dark 覆盖
   ├─ lib/
   │  ├─ api.ts              # fetch 封装 / token / 401 刷新重放 / ApiError
   │  ├─ auth.tsx            # AuthProvider + useAuth + useClassCode
   │  ├─ query.ts            # QueryClient + queryKeys 规范
   │  ├─ schemas.ts          # 前端 zod 校验（shared 的运行时副本）
   │  ├─ theme.tsx           # 深色模式（light/dark/system）
   │  └─ cn.ts               # clsx + tailwind-merge
   ├─ components/
   │  ├─ AppShell.tsx        # 侧栏 + 顶栏 + 工作区切换 + 移动底栏 + 守卫
   │  ├─ PageHeader.tsx  DataTable.tsx  StatCard.tsx  Pagination.tsx
   │  ├─ PlaceholderPage.tsx ChangePasswordDialog.tsx Dropdown.tsx
   │  └─ ui/                 # Button/Input/Textarea/Select/Card/Badge/Dialog/
   │                         # Sheet/Toast/Skeleton/EmptyState/Tabs/Tooltip/Avatar/Progress
   └─ routes/                # 一个路由一个文件
      login.tsx  index.tsx  checkin.tsx  checkin.$activityId.tsx
      signup.tsx score.tsx files.tsx members.tsx settings.tsx
```

## 设计 token

| 语义 | 浅色 | 暗色 |
| --- | --- | --- |
| `--cp-brand` | `hsl(221 83% 45%)` ≈ #1D4ED8 | `hsl(217 91% 62%)` |
| `--cp-accent` | `hsl(199 89% 48%)` ≈ #0EA5E9 | `hsl(199 89% 58%)` |
| `--cp-bg` | `hsl(210 40% 98%)` | `hsl(222 47% 7%)` |
| `--cp-surface` | `#fff` | `hsl(222 40% 10.5%)` |
| `--cp-fg` / `--cp-fg-muted` | `hsl(222 47% 11%)` / `hsl(215 18% 42%)` | `hsl(210 40% 96%)` / `hsl(215 20% 68%)` |
| `--cp-border` | `hsl(214 32% 91%)` | `hsl(217 30% 19%)` |
| 圆角 / 阴影 | `--radius-card: 12px` / `--shadow-card`（克制） | 同 |

Tailwind 类名：`bg-bg` `bg-surface` `bg-surface-2` `text-fg` `text-fg-muted` `text-fg-subtle`
`border-border` `bg-brand` `text-brand` `bg-brand-soft` `bg-accent-soft` `bg-success-soft`
`bg-warning-soft` `bg-danger-soft` `rounded-card` `shadow-card` `shadow-pop`。

字号：正文 14px、表格 13px、标题只到 `h3`（`<h1>` 22–26px / `<h2>` 18px / `<h3>` 15px）。

断点：`md`(768) 以上有侧栏（≥1280 默认展开，768–1279 默认收起、可手动展开）；
`<768` 隐藏侧栏，显示底部 Tab（签到/报名/积分/文件/我的）+ 居中凸起的扫码按钮。

## useAuth()

```ts
const {
  status,            // 'loading' | 'authenticated' | 'anonymous'
  user,              // SessionUser | null
  workspaces,        // WorkspaceItem[]（{slug,name,code,role,duty,canManage}）
  platform,          // 是否平台管理员
  grants,            // {role,scopeType,scopeId}[]
  currentWorkspace,  // WorkspaceItem | null（localStorage 记忆）
  setWorkspace,      // (slug: string) => void
  logout,            // () => Promise<void>
  refreshMe,         // () => Promise<void>
  login,             // ({sno,password}) => Promise<{mustChangePassword}>
  isAuthenticated,
  canManage,         // 当前工作区可管理（canManage || platform）
  hasRole,           // (roles: string[]) => boolean
} = useAuth();

const classCode = useClassCode(); // 当前工作区 code，接口的 ?classCode= 用它
```

## api

```ts
import { api, ApiError, errorMessage } from '@/lib/api';

await api.get<Activity[]>('/activities', { query: { classCode, status: 'open' } });
await api.post<Activity>('/activities', payload);
await api.post('/activities/' + id + '/checkin', { passcode });
```

- 路径是 **相对 `/api`** 的；自动附带 Bearer；401 自动刷新一次并重放，失败清空并跳 `/login`。
- 失败一律抛 `ApiError`，直接 `toast.error(errorMessage(err))`。

## DataTable 列定义

```ts
import { DataTable, type Column } from '@/components/DataTable';

const columns: Column<Row>[] = [
  { key: 'name', header: '姓名', cell: (row) => row.name },
  { key: 'sno', header: '学号', width: '120px', cell: (row) => row.sno },
  { key: 'role', header: '身份', align: 'center', hideBelow: 'sm', cell: (row) => <Badge>{row.role}</Badge> },
];

<DataTable
  columns={columns}
  rows={data?.items}
  rowKey={(row) => row.id}
  loading={isLoading}
  error={error ? errorMessage(error) : null}
  onRetry={refetch}
  emptyTitle="还没有记录"
  footer={<Pagination page={page} size={size} total={data?.total ?? 0} onChange={setPage} />}
/>
```

`Column<T>`：`{ key, header, cell(row,index), width?, align?, className?, headerClassName?, hideBelow? }`。

## 业务 agent 约定

1. **路由文件固定**：`routes/checkin.tsx` → `/checkin`，`routes/checkin.$activityId.tsx` → `/checkin/$activityId`……
   只替换文件内的组件实现，保持导出名；新增页面请在 `src/router.tsx` 的 `appLayoutRoute` 下加路由。
2. **页面结构**：`<PageHeader title description actions />` + `<DataTable />` / `<Card />`；不要再写裸 `<table>`。
3. **数据层**：`useQuery({ queryKey: queryKeys.xxx(...), queryFn })`；`queryKeys` 在 `src/lib/query.ts`，
   写操作成功后 `invalidateQueries({ queryKey: queryKeys.xxx(...) })`。
4. **提示**：成功/失败都用 `useToast()`，错误文案取后端 `message`（`errorMessage(err)`）。
5. **表单**：`Field` + `Input/Textarea/Select`，校验用 `src/lib/schemas.ts` 的 zod（或页面内新建 schema，
   配合 `fieldErrors()` 摊平错误）。`@hookform/resolvers` 未安装，用 zod 的 `safeParse` 手动接。
6. **共享类型**：`import type { Paged, SessionUser, WorkspaceItem } from '@classplus/shared'` ——
   该包是 CommonJS 产物，**只能 `import type`**；运行时值（常量/schema）放在 `src/lib/schemas.ts`。
7. **权限**：写操作前用 `useAuth().canManage` / `hasRole([...])` 控制按钮可见性，后端仍会校验。
8. **移动端**：<768 时底部 Tab 已占位，页面内容底部留白由 `AppShell` 处理；表格列用 `hideBelow` 收敛。
9. **不要新增 npm 依赖**；需要的东西先用已装的（lucide-react / recharts / qrcode / @zxing/browser / zustand 无）。
10. **改完必须能过**：`npx tsc --noEmit && npx vite build`。
