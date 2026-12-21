# ClassPlus HarmonyOS NEXT 原生壳（ArkTS + ArkWeb + Push Kit）

本目录是 ClassPlus 鸿蒙原生壳（API 12+ / HarmonyOS NEXT）的工程骨架，与 Android 壳保持 **100% 一致的 `ClassPlusNative` JsBridge 契约**，使 `apps/web` 前端能力门面（`apps/web/src/lib/capability/`）无需任何平台特判即可直接运行。

## 目录结构

```text
harmonyos/
├── README.md
└── entry/src/main/
    ├── module.json5                          # 权限声明 + classplus:// DeepLink Skills
    └── ets/
        ├── bridge/ClassPlusBridge.ets        # ClassPlusNative 桥接实现（与 Android JsBridge.kt 对齐）
        ├── router/DeepLinkRouter.ets         # IN_APP_HOSTS / SSO_NAV_HOSTS 隔离与 DeepLink 校验
        └── pages/Index.ets                   # ArkWeb 宿主容器、安全区派发、返回键协议与 Push Kit 接入
```

## 与 Android 壳的契约对齐矩阵

| 能力 | `ClassPlusNative` 方法 | HarmonyOS NEXT 实现 |
|---|---|---|
| 桥版本与可信域 | `getBridgeVersion()` / `isTrustedOrigin()` | 返回 `4`，仅对 `IN_APP_HOSTS` 暴露 |
| 安全区适配 | `getSafeAreaInsets()` + `cp:insets` | 读取 `window.AvoidAreaType.TYPE_SYSTEM` / `TYPE_NAVIGATION_INDICATOR` |
| 返回键协议 | `window.__cpBack()` | `onBackPress()` 先尝试关前端弹窗，再 `webController.backward()` |
| 屏幕常亮 / 高亮 | `keepScreenOn(bool)` / `setScreenBrightness(level)` | `windowClass.setWindowKeepScreenOn()` / `setWindowBrightness()` |
| 系统分享 | `shareText(title, text)` | `systemShare.SharedData` + `ShareController` |
| 桌面卡片刷新 | `refreshWidgetsNow()` | `formProvider.updateForm()`（ArkTS Service Widget） |
| 推送通道 | Push Kit (`pushService.getToken()`) | 上报至后端 `POST /api/push/devices` (`channel: 'harmony'`) |

## 快速接入（DevEco Studio 5.0+）

1. 在 DevEco Studio 中新建 Empty Ability（Stage 模型，API 12+），将本目录 `entry/src/main/` 覆盖进工程。
2. 在 AppGallery Connect 开通 **Push Kit** 与 **App Linking**，配置 `client_id` 到 `module.json5`。
3. 如需开启桌面课表/签到卡片，在 `entry/src/main/ets/widget/` 新建 FormExtensionAbility，并在 `ClassPlusBridge.refreshWidgetsNow()` 中调用 `formProvider.updateForm()`。
