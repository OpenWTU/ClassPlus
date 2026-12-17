# 安全策略

## 报告漏洞

请**不要**通过公开 issue 披露安全问题。请使用 GitHub 仓库的 **Security → Report a vulnerability**（私密安全报告）提交，并尽量包含：

- 影响的版本 / 提交
- 复现步骤与影响范围
- 可能的修复建议（可选）

我们会尽快确认并回复。

## 部署安全提示

- 不要把 `apps/api/.env`、`keystore.properties`、`keystore/`、`*.jks` 提交进仓库。
- 生产环境务必将 `JWT_SECRET`、`STORAGE_SECRET`、数据库口令设为强随机值。
- 若使用 Web Push，请自行生成 VAPID 密钥（`npx web-push generate-vapid-keys`），不要复用示例值。
- 若使用 Casdoor / MinIO / 网盘接入，请按最小权限配置凭据。
- 上报到服务端的定位、Wi‑Fi、蓝牙等环境信息属于个人信息：仅在本人同意且功能所需的窗口内采集，请遵守当地法律法规。

## 支持范围

安全修复默认只针对默认分支的最新版本。
