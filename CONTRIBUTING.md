# 参与贡献

感谢愿意改进 ClassPlus。提交前请先看以下几点：

## 开发流程

1. Fork 本仓库并新建分支：`feat/xxx` 或 `fix/xxx`
2. 安装依赖：`pnpm install`（需要 Node ≥ 20 与 pnpm 12）
3. 改完先自测：
   ```bash
   pnpm --filter @classplus/api test     # API 纯逻辑单测
   pnpm --filter @classplus/web lint     # Web 类型检查
   python3 scripts/check-version-sync.py # 版本号四处一致（发版时）
   ```
4. 提交 PR，说明**改了什么、为什么改、怎么验证**；界面变化请附截图（不要带真实学生信息）。

## 代码约定

- 业务规则与边界条件请优先抽成**纯函数**并补单测（参考 `*.pure-test.ts`）。
- 涉及权限 / 可见范围的改动，务必说明对「学生 / 班委 / 跨班管理员 / 平台管理员」的影响。
- 不要在代码、注释、测试数据里写真实姓名、学号、手机号或生产地址；用占位数据。
- 提交信息建议用 Conventional Commits（`feat:`、`fix:`、`docs:`、`refactor:`…）。
- 新增环境变量必须同步更新 `apps/api/.env.example` 与 README。

## 行为准则

参与本项目即表示同意保持友善、尊重的交流；不支持针对个人的骚扰、歧视或泄露他人隐私。
