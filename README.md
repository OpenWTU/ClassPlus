# ClassPlus

> 把班级事务收进**一个站点**：签到签退、报名、积分、请假、网盘、通知/待办/课表，以及 Web / iOS PWA / Android / HarmonyOS 多端。

ClassPlus 是一套面向高校班级的开源班级事务系统。后端 NestJS + Prisma + PostgreSQL，前端 React PWA，另带 Android（Kotlin WebView 壳）与 HarmonyOS NEXT（ArkTS 骨架）客户端。所有业务数据都在自己的库里，不依赖第三方 SaaS。

## 功能

- **身份与权限**：班级 / 年级 / 学院组织树；学号 + 密码登录（scrypt，首登强制改密）；JWT；可选 Casdoor OIDC SSO；班委 / 跨班管理员 / 平台管理员角色与工作区隔离；登录设备风控（Passkey/WebAuthn 数据模型已预留，接入待实现）。
- **活动与签到**：课程、自习、活动、报名分组等多类型活动；签到 / 签退双窗；二维码（大屏动态码 / 反向扫码）、口令、定位围栏；迟到 / 早退 / 缺勤判定；请假联动；大屏投屏与实时更新。
- **到场证据（环境指纹）**：签到窗口内采集 Wi‑Fi BSSID / BLE / GPS 环境快照（按活动派生盐哈希入库；同场共识判定已预留、尚未启用）。Android 端支持无感静默采集，Web / iOS PWA 以定位围栏 + 动态二维码为主。
- **报名与分组**：多组别报名、人数限制、分组可见性、报名名单导出。
- **积分与结算**：签到积分规则（准时 / 迟到 / 缺勤 / 早退 / 缺签退组合）、自动结算、手工调整、作废与审计；请假审批流。
- **文件与网盘**：本地磁盘或 S3 / MinIO 存储；预签名直传、目录与权限、版本、外链分享；可选联通云盘（wopan）直连。
- **通知与提醒**：站内通知（WebSocket 实时 + 轮询兜底）；班务通知；**Web Push（自签 VAPID，支持 iOS 16.4+ 主屏 PWA / APNs）**；签到 / 签退到点提醒（服务端每分钟扫描已订阅设备，Android 端由本地精确闹钟负责）。
- **其他**：待办、课表、概览、审计日志、设备档案、应用版本分发与更新提示。

## 技术栈

| 层 | 技术 |
|---|---|
| API | NestJS 11 · Prisma 6 · PostgreSQL · WebSocket（`@nestjs/platform-ws`）· `web-push` · `node:test` |
| Web | React 19 · Vite · TypeScript · Tailwind CSS v4 · TanStack Router / Query · PWA（Service Worker + Web Push） |
| Android | Kotlin · Gradle · WebView 薄壳（前台服务、精确闹钟、WorkManager 兜底、通知） |
| HarmonyOS | ArkTS · ArkWeb 薄壳（实验性骨架，部分桥接能力未实现） |

## 仓库结构

```
apps/api/            NestJS API（auth / identity / activity / checkin / signup / score / file / notice / todo / timetable / push / realtime / archive / app / overview）
apps/web/            React PWA（登录、签到、报名、积分、请假、文件、通知、待办、课表、设置；public/sw.js 推送与离线）
packages/db/         Prisma schema + migrations + seed（演示数据）
packages/shared/     Zod 校验、领域契约与共享类型
android/             Android 客户端（Kotlin，WebView 壳）
harmony/             HarmonyOS NEXT 客户端（ArkTS 骨架）
infra/               nginx 配置、部署脚本、演示种子 SQL、冒烟脚本
scripts/             版本号一致性等仓库校验脚本
```

## 快速开始

### 环境要求

- Node.js ≥ 20（建议 22）、pnpm 12（`corepack enable` 或 `npm i -g pnpm`）
- PostgreSQL ≥ 14（在 16 上验证）
- 可选：JDK 17 + Android SDK 用于构建 Android 壳；DevEco / hvigor 用于 HarmonyOS

### 1. 安装依赖与配置

```bash
git clone https://github.com/OpenWTU/ClassPlus.git classplus && cd classplus
pnpm install
cp apps/api/.env.example apps/api/.env
# 修改 apps/api/.env 里的 DATABASE_URL 与 JWT_SECRET
```

### 2. 建库与迁移

```bash
# 先创建一个空数据库（示例用 psql）
createdb classplus

pnpm db:generate                                         # 生成 Prisma Client
pnpm --filter @classplus/db exec prisma migrate deploy   # 应用迁移
```

### 3. 灌入演示数据（可选）

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f infra/seed/demo-class.sql
# 建出 DEMOG / DEMO01 与管理员 demo_admin（口令 123456，仅供本地）
pnpm db:seed
```

### 4. 启动开发

```bash
PORT=3100 pnpm api:dev     # API: http://127.0.0.1:3100（Vite 代理目标）
pnpm web:dev               # Web: http://localhost:5173
```

打开 `http://localhost:5173`，用 `demo_admin / 123456` 登录（如果执行了演示种子）。

### 运行测试

```bash
pnpm --filter @classplus/api test     # API 纯逻辑单测（node:test）
pnpm --filter @classplus/web lint     # Web 类型检查
pnpm build                            # 全量构建（packages → api → web）
```

## 环境变量

完整清单与注释见 [`apps/api/.env.example`](apps/api/.env.example)。核心项：

| 变量 | 必填 | 说明 |
|---|---|---|
| `DATABASE_URL` | ✅ | PostgreSQL 连接串 |
| `JWT_SECRET` | ✅ | JWT 与个人码签名密钥，必须改为强随机串 |
| `PORT` | | API 端口，默认 3000（开发期建议 3100 以配合 Vite 代理） |
| `CORS_ORIGIN` | | 允许的前端 origin，多个用逗号分隔 |
| `APP_WEB_URL` / `WEB_BASE_URL` | | 前端站点地址（链接拼接） |
| `STORAGE_DIR` / `STORAGE_SECRET` | | 本地文件存储目录与签名密钥（不配则文件域降级为 503） |
| `MINIO_*` | | S3 / MinIO 对象存储（与 STORAGE_DIR 二选一） |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | | Web Push（`npx web-push generate-vapid-keys`） |
| `CASDOOR_*` | | Casdoor SSO 接入（可选） |
| `WOPAN_*` | | 联通云盘接入（可选） |

> 任何情况下都不要把真实 `.env`、`keystore.properties`、`keystore/`、`*.jks` 提交进仓库（`.gitignore` 已覆盖）。

## 客户端构建

### Android（Kotlin 薄壳）

```bash
cd android
gradle :app:assembleDebug      # 需要 JDK 17、Android SDK（compileSdk 37）与 Gradle 9.x
```

- 仓库不含 `gradlew`，请用本机 Gradle 或自行生成 wrapper。
- 发布签名读取 `android/keystore.properties`（已 gitignore），字段：`storeFile` / `storePassword` / `keyAlias` / `keyPassword`。未配置时 release 不签名 / 使用 debug 签名。
- 应用包名：`cn.lizishuo.classplus`（可在 `build.gradle` 中用 `-PappPackage=...` 覆盖）。
- 壳内不走 Web Push：系统通知由原生前台服务、WorkManager 与 `AlarmManager` 精确闹钟负责（签到 / 签退到点提醒）。

### HarmonyOS NEXT（ArkTS 骨架）

用 DevEco Studio 打开 `harmony/` 或 hvigor 构建；目前是实验性骨架，详见 `harmony/README.md`。

## 部署要点

- 生产拓扑通常是：Nginx（TLS 终结，`/api` 与 `/ws` 反代到 127.0.0.1:3000，静态文件指向 `apps/web/dist`）+ `node apps/api/dist/main.js`。
- `infra/nginx/` 有站点配置参考，`infra/deploy/` 有部署脚本骨架。**所有主机地址、域名、SSH 密钥路径、数据库口令都在你的环境里配置**，仓库中的值均为占位示例（`example.com` / 文档保留 IP）。
- 数据库迁移：`pnpm --filter @classplus/db exec prisma migrate deploy`。
- 反向代理时确保传递 `X-Forwarded-For`，API 只信任回环地址上的这一跳。

## 文档

- 本 README 覆盖使用与开发所需的公开信息；API / 业务规则可在 `apps/api/src`、`apps/web/src` 的注释与 `docs` 注释引用中查阅。
- 更详细的设计记录（项目总方案、API 契约、签到积分规则、多端方案等）为**内部文档**，不随开源仓库分发。

## 参与贡献

欢迎提交 issue 与 PR，先读 [`CONTRIBUTING.md`](CONTRIBUTING.md) 与 [`SECURITY.md`](SECURITY.md)。提交前请确保不包含任何真实学生信息或生产凭据。

## 许可证

[MIT](LICENSE) © ClassPlus contributors
