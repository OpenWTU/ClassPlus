# ClassPlus · HarmonyOS NEXT 壳（骨架 v0）

> **本目录是什么**：一个**能装、能打开、能吃登录态、能收深链**的鸿蒙壳骨架。
> 界面一行不写 —— 加载 `apps/web` 的同一份产物，平台差异全部收在壳与桥里。
>
> **本目录不是什么**：还不是完整客户端。扫码 / 选文件 / 下载 / Push Kit 都是**显式未实现**
> （返回失败让网页走降级），清单见 §5。

---

## 1. 目录结构

```
harmony/
├── build-profile.json5         产品与模块构建配置（compatibleSdkVersion 5.0.0(12)）
├── hvigorfile.ts / oh-package.json5
├── AppScope/
│   ├── app.json5               bundleName cn.lizishuo.classplus.huawei（**必须**与 Android 不同）
│   └── resources/base/element/string.json
└── entry/
    ├── build-profile.json5 / hvigorfile.ts / oh-package.json5
    └── src/main/
        ├── module.json5        权限 + 深链 skills（https /app + classplus://）
        ├── ets/
        │   ├── entryability/EntryAbility.ets   窗口 + 深链解析（onCreate & onNewWant）
        │   ├── pages/Index.ets                 唯一页面：Web + javaScriptProxy
        │   ├── bridge/HarmonyBridge.ets        原生桥（方法名与 Android 一致）
        │   └── common/Config.ets               BASE_URL / 可信 host / 桥版本
        └── resources/base/{element,profile,media}
```

**缺的资源**：`AppScope/resources/base/media/app_icon.png` 与
`entry/src/main/resources/base/media/app_icon.png` 需要放 512×512 图标
（本仓库不放二进制，从 `apps/web/public/icons/icon-512.png` 复制即可）。

---

## 2. 桥契约（与 Android `JsBridge.kt` 一一对应）

网页侧只有一份 `apps/web/src/lib/capability/bridge.ts`，它不认识"这是安卓还是鸿蒙"，
所以**对象名与方法名必须完全一致**。

| 方法 | v0 状态 | 说明 |
|---|---|---|
| `bridgeVersion()` | ✅ | 返回 2（网页要求 ≥ 1 才认桥） |
| `isTrusted()` | ✅ | 按当前页面 URL 的 host 判定（fail-closed） |
| `hostKind()` | ✅ **新增** | 返回 `'harmony_shell'`，让网页把鸿蒙壳与 Android 壳分开 |
| `appInfo()` / `deviceInfo()` | ✅ | JSON 字符串；不可信时返回 `{}` |
| `getSafeAreaInsets()` | ⚠️ 占位 | v0 返回零值；真机底栏被手势条压住再补 `getWindowAvoidArea()` |
| `setColorScheme()` | ✅ | `controller.setDarkMode()` |
| `setKeepAwake()` | ✅ | `setWindowKeepScreenOn()`，失败不影响页面 |
| `openExternal()` | ✅ | 只放行 http/https（与网页 `safeExternalTarget()` 同一道防线） |
| `openPath()` | ✅ | 站内相对路径校验（拒 `//`、拒 `://`） |
| `adoptSession()` | ✅ 内存 | 网页把 token 交给壳；v0 只存内存，接 Push Kit 后改 Preferences |
| `startScan()` | ❌ | 返回 `{ok:false, reason:'harmony_scan_todo'}`，网页退回口令/代签 |
| `pickFile()` | ❌ | 回调失败，网页退回 `<input type=file>` |
| `downloadFile()` | ❌ | 回调失败，网页退回浏览器下载 |

---

## 3. 网页侧配合（已完成，在 `apps/web` 里）

为了让这个壳"一装上就正确"，`apps/web` 侧做了三件事（已提交）：

```ts
// apps/web/src/lib/capability/host.ts
kind: 'android_shell' | 'harmony_shell' | …      // 新宿主种类
export function isNativeShell(kind?): boolean    // "在任意壳里"的唯一判断
// detectHost()：桥可信时由桥自报 hostKind，不靠 UA 猜
```

- `probe.ts` 给 `harmony_shell` 的假设：`calendar: NO`（鸿蒙没有 CalendarContract）、
  `push: NO`（ArkWeb 不支持 Web Push，等 Push Kit），其余同 Android 壳
- 10 处 `kind === 'android_shell'` 的硬编码改成 `isNativeShell()`
  —— 否则鸿蒙壳在每一处都退化成浏览器行为（注册 SW、返回键失效、下载走错路）
- 定位权限引导文案按平台分开（鸿蒙的设置路径与 Android 不同）

**实测**（伪装 UA + 注入桥，生产站）：

```
hostKind = harmony_shell · Service Worker 未注册 · 返回键协议可用 ✅
hostKind = android_shell（桥无 hostKind 时，回退正确）        ✅
```

---

## 4. 怎么构建

### 4.1 本机 Linux 构建（**已跑通**，不需要 DevEco）

```bash
# 一次性：下载官方 Linux 工具链（自带 SDK 与 hdc，2.7GB）
#   https://developer.huawei.com/consumer/cn/download/command-line-tools-for-hmos  → Linux (64-bit)
#   解压到 ~/harmony-tools/command-line-tools

bash harmony/scripts/build-locally.sh
```

产物：`~/harmony-build/entry/build/default/outputs/default/entry-default-unsigned.hap`（约 40KB）。

**已实测通过**（2026-12-13，命令行工具 26.0.1.450 / hvigor 6.26.22）：
`hvigorw assembleHap` → `BUILD SUCCESSFUL`，`ets/modules.abc` 已编译进包。

### 4.2 构建时的四个坑（都已修，记下来省下次）

| 现象 | 原因 | 解法 |
|---|---|---|
| `00306003 Invalid project path` | 仓库路径含中文（`桌面/项目/班级站群`） | 同步到 ASCII 路径再编（脚本已做） |
| `module.json5 uris[0] pathPrefix must be valid` | 鸿蒙的 skill uri **没有 `pathPrefix`** | 改用 `pathStartWith` |
| `reason/usedScene mandatory for user_grant` | `CAMERA`、`KEEP_BACKGROUND_RUNNING` 是 user_grant | 两个权限都补 `reason` + `usedScene` |
| `$media:app_icon not defined` | 缺图标，且 `app_name` 在 AppScope 与 entry 重复声明 | 两处 media 各放 `app_icon.png`；`app_name` 只留 AppScope |

### 4.3 ArkTS 编译期发现的两个 API 误用（纯读码看不出来）

| 代码 | 报错 | 正解 |
|---|---|---|
| `new URL(uri)` | `Cannot find name 'URL'` | ArkTS 没有浏览器全局 URL → 改用正则解析（深链格式是我们自己定的） |
| `controller.setDarkMode(WebDarkModeOptions)` | `webview 无 WebDarkModeOptions`，`WebDarkMode`/`WebColorScheme` 也不存在 | 那是 **API 20** 的接口；5.0.0(12) 没有。主题交给网页自己的 `data-theme` |

> 这两条印证了"能编译"的价值：它们是**语义正确、但 SDK 里不存在的 API**，
> 只靠读文档很容易漏。

### 4.4 需要 DevEco Studio 的部分（签名与装机）

```bash
# 1. 装 DevEco Studio 5.0（含 HarmonyOS SDK API 12）
# 2. 打开本目录，首次会提示 Sync
# 3. 真机开「开发者模式 + USB 调试」，DevEco 会自动识别
# 4. 运行 → 选真机
```

命令行构建用 §4.1（已验证）；**签名与装机仍要在 DevEco 或 AGC 完成** ——
签名需要 AGC 下发的证书与 Profile（`.p7b` 绑定 bundleName 与设备 UDID）。

**签名**（真机安装必须）：

- DevEco → `File → Project Structure → Signing Configs` → 勾选自动签名（需登录华为账号）
- 或手动：`build-profile.json5` 的 `signingConfigs` 填 `.p12` + `.cer` + `.p7b`
- 产物：`entry/build/default/outputs/default/entry-default-signed.hap`

**包名规则**：AGC 要求 HarmonyOS 包名**不能与 Android 包名相同**，所以本工程用
`cn.lizishuo.classplus.huawei`（Android 是 `cn.lizishuo.classplus`）。
后缀没用 `.harmony` 是因为 **`harmony` 是保留关键字，AGC 表单直接拒绝**。
这个值要与 AGC「新建 APP ID」里填写的完全一致，否则真机安装会报签名/包名不匹配。

**不上架 AppGallery**：教育类目需要企业主体，2 个用户不值得。出 `.hap` 手动安装即可；
但**创建 APP ID 本身**仍是必需的 —— Push Kit 与自动签名都挂在它下面。

---

## 5. 验收清单（必须在真机做）

| # | 项 | 期望 | 当前 |
|---|---|---|---|
| 1 | 安装 `.hap` 并启动 | 桌面出现图标，打开落在首页 | 待验 |
| 2 | 登录一次 | 首页数据正常（不是白屏） | 待验 |
| 3 | `hostKind` 判定 | 网页 `window.__CP_HOST__ === 'harmony_shell'` | 待验（网页侧已用模拟桥验过） |
| 4 | 定位签到一次 | 在教室能签上（围栏判定在服务端） | 待验 |
| 5 | 深链 `classplus://open?path=/score` | 打开 App 并跳到积分页 | 待验 |
| 6 | 深链 `https://…/app/checkin` | 冷启动/热启动都能跳到签到页 | 待验 |
| 7 | 返回键 | 网页有栈时先回网页，栈空才退出 | 待验（v0 用 WebView 自身后退） |
| 8 | 锁屏 10 分钟后前台行为 | 与 Android 的差异记录在此 | 待验 |

> **第 7、8 条是本骨架最可能不达标的两处**：ArkWeb 的返回键需要接入
> `__cpBack` 事件协议（v0 只用 `accessBackward()`），后台存活策略也要按
> 鸿蒙的后台任务规范重做。这两条要在真机上先测，再决定是否值得继续投入。

---

## 5.1 用「鸿蒙云手机」替代真机（推荐先走这条）

没有真机时，DevEco 的**鸿蒙云手机**（Remote Device）完全够验骨架：

```
DevEco Studio → Tools → Device Manager → 云手机 → 远程连接
→ 选中云机后直接 Run（DevEco 会把 hap 装到云机上）
```

**时间成本**：连上到跑起来约 10 分钟；§5 的 1/2/3/5/6/7 条 1 小时内能验完。
云手机按时长计费（示例那台剩 15 小时足够），**验完就断开**，别挂着。

### 命令行（比点 UI 快，尤其验深链）

```bash
hdc list targets                      # 应看到云机
hdc install -r entry-default-signed.hap

# 冷启动 + 深链
hdc shell aa start -a EntryAbility -b cn.lizishuo.classplus.huawei \
  -U "classplus://open?path=/score"

# 热启动深链（先退到桌面，再发一次，验证 onNewWant）
hdc shell aa start -a EntryAbility -b cn.lizishuo.classplus.huawei \
  -U "https://classplus.example.com/app/checkin"

hdc shell hilog | grep -iE "classplus|ArkWeb|EntryAbility"
```

### 哪些结论算数、哪些不算数

| §5 条目 | 云手机 | 说明 |
|---|---|---|
| 1 装得上、能打开 | ✅ 可信 | 与真机同一套签名与安装链路 |
| 2 登录态正常 | ✅ 可信 | ArkWeb 的 cookie/storage 行为与真机一致 |
| 3 `hostKind` 判定 | ✅ 可信 | 桥注入与 UA 都在云机上真实运行 |
| 5/6 深链冷热启动 | ✅ 可信 | 用 `aa start -U` 比手点更可复现 |
| 7 返回键 | ⚠️ 部分 | 云机可能没有实体手势条，`accessBackward()` 只能验"逻辑分支" |
| 4 定位签到 | ⚠️ 不可信 | 云机是模拟位置；**围栏判定必须在真机验**，云机上用扫码/口令路径验通即可 |
| 8 后台存活 | ❌ 不可信 | 云机的后台策略与真机不同，别用它下结论 |

**结论**：云手机可以决定"这条路要不要继续"（第 1/2/3 条），
但不能替代真机做"围栏内能不能签上"和"锁屏后还活着吗"这两件事。

---

## 5.2 谁做什么（协作边界）

这台开发机上**没有鸿蒙工具链**（`hdc` / `ohpm` / DevEco 全无），所以下列步骤
只能由持有 DevEco + 华为账号的机器完成，脚本与代码在本仓库准备好：

| 步骤 | 谁做 | 为什么 |
|---|---|---|
| 建 APP ID、生成 CSR/证书 | **你** | 需要登录华为账号，涉账号与实名 |
| DevEco 里连云手机、Run | **你** | GUI + 账号态，无法代点 |
| 编译 `hvigorw assembleHap` | 你的机器 | 需要 HarmonyOS SDK，本机没有 |
| 安装与深链自测 | **你**（跑一条脚本） | `scripts/smoke-cloud-phone.sh`，见下 |
| ArkTS 代码、配置、桥契约 | 我 | 纯文本可改可审 |
| 网页侧宿主识别、能力表 | 我 | 已完成并实测 |

### 一条命令做自测

```bash
# 在装了 DevEco 的机器上，把签名好的 hap 路径传进来
bash harmony/scripts/smoke-cloud-phone.sh /path/to/entry-default-signed.hap
```

脚本会依次：装包 → 冷启动 → 校验前台应用 → 冷启动深链 `/score` →
热启动深链 `/app/checkin` → 抓 10 秒 hilog 里的关键行，最后打印一份对照表。

## 5.3 签名：AGC 手工建证书的实测结论（2026-12-13）

**结论：不要在浏览器里手工走 CSR 上传这条路，用 DevEco 的「自动签名」。**

实测记录（供以后排查，别再重踩）：

| 步骤 | 结果 |
|---|---|
| `keytool -genkeypair -keyalg RSA -keysize 2048` + `-certreq` | 提交报「CSR 文件无效」 |
| 把 keytool 的 DER 头改成标准 `BEGIN CERTIFICATE REQUEST` | 同上 |
| `openssl req -new -sha256`（RSA 2048，`-verify` 通过） | 同上 |
| 抓包看服务端真实错误 | `{"ret":{"code":205389875,"msg":"[AppGalleryConnectProvisionService]invalid csr."}}` |
| 探针验证文件是否到达页面 | `change` 事件**触发**、文件确实在（`classplus-keytool-std.csr:1037`），但 Element UI 的上传列表始终为空 → 组件把文件丢了，提交时很可能发的是**空文件** |

**两个独立的问题叠在一起**：

1. 浏览器侧：AGC 的上传组件在本环境的无头浏览器里不接受文件（脚本挂载与人工选择都进不了它的 `fileList`）
2. 凭证链：即使证书拿到，**调试 Profile 必须绑定设备 UDID**，而云手机的 UDID 只有 DevEco/hdc 能读

所以这条路（浏览器手工建证书）在当前环境走不通，不是 CSR 格式的问题那么简单。

### 正确做法

```
DevEco → File → Project Structure → Signing Configs → 勾「自动签名」→ 登录华为账号
→ 它会自动完成：生成密钥 → 申请调试证书 → 申请调试 Profile（含云机 UDID）→ 配置签名
→ 然后直接 Run 到云手机
```

自动签名成功后，三个文件在 `~/.ohos/config/`（`*.p12` / `*.cer` / `*.p7b`）。
把它们拷到本机，就能用 `build-locally.sh` 出**已签名**的 hap（`build-profile.json5` 里加
`signingConfigs` 指向这三个文件即可）。

## 6. 下一步（按性价比排序）

1. **真机装一次**（半天）—— 只验 §5 的第 1/2/3 条，确认"这条路能走"
2. **返回键 + 安全区**（1 天）—— 接 `__cpBack`、`getWindowAvoidArea()`
3. **扫码**（1 天）—— `@kit.CameraKit` + `scanBarcode`，让签到不依赖定位精度
4. **Push Kit**（2 天）—— 需 AGC 项目；先在网页侧 `probe` 里把 `push` 改成 yes
5. **服务卡片**（3 天）—— 最后做：它要照搬 Android `WidgetData` 的判定逻辑

第 1 条不通（比如真机装不上、或 ArkWeb 登录态异常），就该停下来 ——
两位同学用卓易通装 APK 已经可用，不要为了"有个鸿蒙版"继续投时间。

---

## 7. 为什么**不**做成元服务（已决策，2026-12-13）

AGC 建 APP ID 时会问「应用类型：应用 / 元服务」。这里明确选 **应用**，理由是
官方《元服务规格》里三条硬约束与本项目直接冲突：

| 官方约束 | 与本项目的关系 |
|---|---|
| **禁止使用 ArkWeb 组件**，涉及网页显示必须用 `AtomicServiceWeb` | 本骨架的全部价值就是 ArkWeb + `javaScriptProxy` 注入 `window.ClassPlusNative`。换组件等于**桥没了** —— 定位、扫码、深链、会话接管全部失效，只剩一个普通网页 |
| **仅支持免安装** | 元服务不能像 `.hap` 那样侧载安装，分发要经华为服务中心（需上架审核）。而当前需求恰恰是"给 2 位同学内部装一个" |
| 所有包 ≤ 10MB、单包 ≤ 2MB，**只能用元服务 API** | 体积不是问题（壳很小），但受限 API 集意味着后续 Push Kit / 后台任务都要另找路径 |

**结论**：元服务适合"即用即走"的轻量场景（查个课表、领张券）。我们是
"长期登录 + 推送 + 小组件"的常驻客户端，用应用形态才对。

如果将来想做"不装也能查今天有没有课"的轻量入口，那应该做**元服务卡片 +
`AtomicServiceWeb` 指向同一份 web 的某个只读页**，与这个壳并存，而不是替代它。

### 包名后缀为什么是 `.huawei`

1. **不能用 `.harmony`**：`harmony` 是保留关键字，AGC 建 APP ID 时不允许
2. **必须与 Android 不同**：Android 侧已占用 `cn.lizishuo.classplus`
3. 剩下可选的后缀里，`.huawei` 是**能通过 AGC 校验**的那个

> 注意：AGC 表单里「仅联运游戏**要求**以 `.huawei` 结尾」是**对游戏的强制约定**，
> 并不等于"非游戏禁用"。实测建 APP ID 时 `.huawei` 可以通过；若在后续审核环节
> 被要求说明联运关系，再改成 `.hos` / `.next` 之类的后缀重签即可
> （代价是所有签名与 APP ID 重来一遍，所以**趁现在定死**）。
