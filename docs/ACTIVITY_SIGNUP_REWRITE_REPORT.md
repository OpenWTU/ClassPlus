# ClassPlus 活动报名系统全面重构报告

- **基线仓库**：`OpenWTU/ClassPlus`（`main` 分支，基线提交 `c61713a` / v1.4.1）
- **交付版本**：`ClassPlus_Activity_Rewrite_v1.4.2.zip`
- **数据库兼容**：**零 Prisma Schema 迁移**，完全兼容现有 `Activity`、`SignupGroup`、`SignupRegistration` 表结构与级联删除规则。

---

## 一、原有问题诊断

1. **无法按活动选择**：原学生端（`SignupBoard.tsx` / `useSignupBoard.ts`）把多个活动的分组扁平混排，缺少活动列表、搜索、状态标识和单活动聚焦视图，活动一多就极难定位。
2. **缺少活动删除与完整生命周期管理**：原管理页无法直接删除活动，也缺少草稿/暂停/结束/重开/复制的完整闭环；创建活动与创建分组割裂，新建一个活动至少要经历多步跳转。
3. **分组删除与成员管理受阻**：
   - 后端 `DELETE /groups/:gid` 原本统计了所有历史报名记录（包括 `cancelled`/`rejected`），导致哪怕无人有效报名也无法删除分组。
   - 管理员在报名明细弹窗中无法对已确认（`confirmed`）成员执行“移出/取消”，也无法触发候补自动递补。
   - 已归档（`archived`）活动的记录仍会出现在 `GET /signup/mine` 中。

---

## 二、核心重构内容

### 1. 后端与共享契约重构（零 Schema 变更）

- **`packages/shared/src/index.ts`**
  - 扩展 `createActivitySchema`：支持 `signupMaxGroups`、`publishNow` 与内联初始分组 `groups[]`，支持“建活动 + 配分组 + 立即发布”单事务一步完成。
  - 新增 `duplicateActivitySchema`（`{ copyGroups?: boolean }`），复制活动时默认同步复制分组配置。
- **`apps/api/src/modules/activity/`**
  - `activity.dto.ts`：`updateActivitySchema` 新增 `signupMaxGroups` 字段，允许随时修改单人最多可报分组数。
  - `activity.policy.ts`：`ACTIVITY_STATUS_FLOW.closed` 增加 `open`，支持将已结束活动重新开启报名。
  - `activity.mapper.ts`：`SerializedActivity` 新增 `signupMaxGroups`、`groupCount`、`signupCount` 实时统计字段。
  - `activity.service.ts` & `activity.controller.ts`：
    - `list()` 批量聚合每个活动的 `groupCount` 与有效 `signupCount`（无 N+1 查询）；`detail()` 同步返回统计值。
    - `create()` 改为数据库事务创建：写入活动、按 `publishNow` 决定直接进入 `open` 或 `draft`，并批量创建初始分组。
    - `update()` 支持更新 `signupMaxGroups`。
    - `duplicate()` 复制 `signupMaxGroups` 及 `SignupGroup` 分组定义，并返回 `copiedGroups`。
- **`apps/api/src/modules/signup/`**
  - `signup.service.ts`：
    - `deleteGroup()` 仅在存在有效报名（`pending` / `confirmed` / `waitlist`）时阻止删除；仅有 `cancelled` / `rejected` 历史记录时允许删除。
    - `mine()` 过滤已归档（`archived`）活动，避免已删活动残留。
  - `signup.pure-test.ts`：新增 3 组单元测试，覆盖一步建活动/分组、`signupMaxGroups` 更新校验、`closed → open` 状态流转与复制契约。

### 2. 前端活动报名模块全面重写

- **学生端（`SignupStudentView.tsx`，替代旧 `SignupBoard.tsx` / `useSignupBoard.ts`）**
  - **按活动选择**：桌面端左右分栏、移动端上下联动；左侧活动列表支持关键词搜索、分组数/已报人数统计、截止时间标签及“我已报 N 组”高亮。
  - **单活动聚焦视图**：右侧聚焦展示当前选中活动的完整信息、规则说明、分组卡片、实时投票统计（`LivePollBreakdown`）与按需加载的本活动花名册（`RosterCard`）。
  - **我的报名面板**：顶部可折叠“我的报名”汇总，支持跨活动一键定位或二次确认取消报名。
- **管理端（`SignupManageView.tsx` + `SignupActivityDialog.tsx`）**
  - **一步新建/编辑活动**：内置快捷时长预设（`+24h / +3d / +7d / +14d`）、限报分组快捷选项、内联分组编辑器与一键模板（单组模板 / 双组互斥 / 分工多组），支持“存为草稿”或“创建并立即发布”。
  - **完整活动生命周期**：按状态筛选（`全部 / 报名中 / 草稿 / 已暂停 / 已结束`）与搜索；支持编辑、发布、暂停、结束、重开、复制（含分组）以及带二次确认的**删除活动**。
  - **分组与成员管理**：`GroupCard.tsx` 集成内联取消与待审核角标；`RegistrationsDialog.tsx` 为已确认成员新增“移出”操作，移除后自动触发候补递补并提示结果；`QuickPollPanel.tsx` 改为单次原子接口创建投票活动。
- **路由与状态层整理**
  - `routes/signup.tsx`：统一为精简调度页，顶部集成“参与报名 / 管理活动”切换与 `+ 新建活动` 入口。
  - `keys.ts` / `api.ts` / `meta.ts` / `board.ts`：统一缓存失效函数 `invalidateSignupAll`、活动 CRUD API 封装、状态元数据与纯排序/筛选逻辑。
  - 删除已废弃的 `SignupBoard.tsx` 与 `useSignupBoard.ts`。

---

## 三、变更文件清单

| 类型 | 文件路径 |
| :--- | :--- |
| 修改 | `packages/shared/src/index.ts` |
| 修改 | `apps/api/src/modules/activity/activity.controller.ts` |
| 修改 | `apps/api/src/modules/activity/activity.dto.ts` |
| 修改 | `apps/api/src/modules/activity/activity.mapper.ts` |
| 修改 | `apps/api/src/modules/activity/activity.policy.ts` |
| 修改 | `apps/api/src/modules/activity/activity.service.ts` |
| 修改 | `apps/api/src/modules/signup/signup.service.ts` |
| 修改 | `apps/api/src/modules/signup/signup.pure-test.ts` |
| 修改 | `apps/web/src/features/checkin/types.ts` |
| 修改 | `apps/web/src/features/signup/api.ts` |
| 修改 | `apps/web/src/features/signup/board.ts` |
| 修改 | `apps/web/src/features/signup/keys.ts` |
| 修改 | `apps/web/src/features/signup/meta.ts` |
| 修改 | `apps/web/src/features/signup/GroupCard.tsx` |
| 修改 | `apps/web/src/features/signup/GroupFormDialog.tsx` |
| 修改 | `apps/web/src/features/signup/QuickPollPanel.tsx` |
| 修改 | `apps/web/src/features/signup/RegistrationsDialog.tsx` |
| 修改 | `apps/web/src/features/signup/RosterCard.tsx` |
| 修改 | `apps/web/src/features/signup/SignupManageView.tsx` |
| 修改 | `apps/web/src/routes/signup.tsx` |
| 新增 | `apps/web/src/features/signup/SignupActivityDialog.tsx` |
| 新增 | `apps/web/src/features/signup/SignupStudentView.tsx` |
| 删除 | `apps/web/src/features/signup/SignupBoard.tsx` |
| 删除 | `apps/web/src/features/signup/useSignupBoard.ts` |

---

## 四、验证结果

| 检查项 | 命令 | 结果 |
| :--- | :--- | :--- |
| 全量构建 | `pnpm build`（shared + db + api + web） | **通过（0 错误）** |
| TypeScript 类型检查 | `pnpm lint`（api & web `tsc --noEmit`） | **通过（0 错误）** |
| 前端 ESLint / Hooks 检查 | `pnpm --filter @classplus/web lint:hooks` | **通过（0 错误，0 警告）** |
| 后端单元测试 | `pnpm --filter @classplus/api test` | **62 / 62 通过** |
| 前端能力与纯逻辑测试 | `pnpm --filter @classplus/web test:capability` | **30 / 30 能力测试 + 7 / 7 纯逻辑测试通过** |
