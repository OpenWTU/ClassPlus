package cn.lizishuo.classplus

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.webkit.JavascriptInterface
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/**
 * JS 桥。
 *
 * ## 契约来源
 *
 * 网页侧只有 `src/lib/capability/` 会碰桥，且它**从不直接调方法名** ——
 * 全部经由 `bridge.ts` 的 `callSync/callBool/callString/callJson/callAsync`。
 * 所以这里的方法名必须与那边逐字一致，改一个字符就是静默失效
 * （`typeof b.downloadFile !== 'function'` → 走 Web 兜底，不报错）。
 *
 * ## 两条通道
 *
 * · **同步**：方法直接 `return`，网页拿到值继续跑（`bridgeVersion`、`deviceInfo`…）
 * · **异步**：网页给一个 `reqId`，原生干完活回调
 *   `window.__cpNative.<event>({reqId, ...})`。
 *   异步的原因很实际：下载/选文件可能几分钟，同步返回会把 JS 线程冻住。
 *
 * ## 线程
 *
 * `@JavascriptInterface` 的方法**跑在 JavaBridge 线程，不是 UI 线程**。
 * 任何碰 WebView 的操作都必须 `post` 回 UI 线程；这里统一用 `ui {}`。
 */
class JsBridge(private val activity: MainActivity) {

    private val context: Context get() = activity.applicationContext

    /* ==================================================================== 元信息 */

    /**
     * 桥契约版本。
     *
     * 网页的 `trustedBridge()` 判定是 `bridgeVersion() >= 1 && isTrusted() === true`。
     * 加方法时 +1；**删/改语义时**才需要网页跟着改。
     */
    @JavascriptInterface
    fun bridgeVersion(): Int = BuildConfig.BRIDGE_VERSION

    /**
     * 这个页面是不是站内页面。
     *
     * 为什么必须由原生给而不是网页自己判断 `location.host`：
     * 桥对**所有**加载了这个 WebView 的页面可见（`addJavascriptInterface`
     * 是 WebView 级别的，不是 per-origin）。一个被注入的第三方页
     * 也能 `typeof ClassPlusNative` 探到它。这个方法是唯一的闸门。
     */
    @JavascriptInterface
    fun isTrusted(): Boolean = activity.isTrustedPage()

    /** 包与设备信息 */
    @JavascriptInterface
    fun appInfo(): String = if (!activity.isTrustedPage()) "{}" else JSONObject().apply {
        put("versionCode", AppInfo.versionCode(context))
        put("versionName", AppInfo.versionName(context))
        put("packageName", context.packageName)
        put("bridgeVersion", BuildConfig.BRIDGE_VERSION)
        put("baseUrl", MainActivity.BASE_URL)
        put("sdk", AppInfo.sdk())
    }.toString()

    /** 硬件与通知状态 */
    @JavascriptInterface
    fun deviceInfo(): String = if (!activity.isTrustedPage()) "{}" else JSONObject().apply {
        put("brand", AppInfo.brand())
        put("model", AppInfo.model())
        put("sdk", AppInfo.sdk())
        put("androidId", AppInfo.deviceId(context))
        put("versionCode", AppInfo.versionCode(context))
        put("notificationEnabled", notificationsEnabled())
        put("realtimeEnabled", RealtimeService.isEnabled(context))
        put("realtimeConnected", AppState.wsConnected)
        put("keepAwake", KeepAwakeScheduler.isActive(context))
        put("exactAlarm", CheckinAlarm.canScheduleExact(context))
        put("accessibilityEnabled", false)
        put("calendarGranted", CalendarSync.hasPermission(context))
        put("insecureStorage", TokenStore.isInsecure())
    }.toString()

    /** 安全区（dp）。壳是 edge-to-edge 的，网页要靠它把底栏抬到手势条之上 */
    @JavascriptInterface
    fun getSafeAreaInsets(): String {
        if (!activity.isTrustedPage()) return "{}"
        val res = context.resources
        val dm = res.displayMetrics
        val topPx = windowInsetTop()
        val bottomPx = windowInsetBottom()
        return JSONObject().apply {
            put("top", (topPx / dm.density).toInt())
            put("bottom", (bottomPx / dm.density).toInt())
            put("left", 0)
            put("right", 0)
        }.toString()
    }

    @Volatile private var insetTop = 0
    @Volatile private var insetBottom = 0

    /** MainActivity 在 `onApplyWindowInsets` 里写入 */
    fun updateInsets(top: Int, bottom: Int) {
        insetTop = top
        insetBottom = bottom
    }

    private fun windowInsetTop(): Int = insetTop
    private fun windowInsetBottom(): Int = insetBottom

    /* ==================================================================== 主题 */

    /**
     * 网页把**它实际生效的**主题告诉壳。
     *
     * 状态栏透明后显示的是页面背景色，但图标的明暗只能由壳来设。
     * 壳自己只能读到系统设置，而网页有三种主题模式（亮/暗/跟随系统），
     * 后两种必然与系统不一致 —— 不同步就会出现"深色图标压在深色背景上"。
     *
     * 返回值恒为 true（这是通知，不是命令），网页不需要处理失败。
     */
    @JavascriptInterface
    fun setColorScheme(dark: Boolean): Boolean {
        if (!activity.isTrustedPage()) return false
        activity.applyColorSchemeFromPage(dark)
        return true
    }

    /* ==================================================================== 外链/设置 */

    /** 用系统打开链接。返回 false 表示"打不开"，网页会提示用户 */
    @JavascriptInterface
    fun openExternal(url: String?): Boolean {
        if (!activity.isTrustedPage()) return false
        val target = (url ?: "").trim()
        if (target.isEmpty()) return false
        val uri = runCatching { android.net.Uri.parse(target) }.getOrNull() ?: return false
        val scheme = uri.scheme?.lowercase()
        // 仅允许 http/https 外链，阻断 intent:// / file:// / content:// 等恶意跳转
        if (scheme != "http" && scheme != "https") return false
        val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, uri)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(context.packageManager) == null) return false
        ui {
            try {
                context.startActivity(intent)
            } catch (e: Exception) {
                WorkerLog.add(context, "openExternal 失败: ${e.message}")
            }
        }
        return true
    }

    /**
     * 跳到系统设置页。
     *
     * `kind` 取值见 `OemSettings`：`notification` / `autostart` / `battery` /
     * `app` / `accessibility`。跳不到就返回 false，网页给文字指引。
     */
    @JavascriptInterface
    fun openSettings(kind: String?): Boolean {
        if (!activity.isTrustedPage()) return false
        return OemSettings.open(activity, kind ?: "app")
    }

    /* ==================================================================== 保活 */

    /** 屏幕常亮（扫码页用）。`mode` 兼容 `true/false/'on'/'off'` */
    @JavascriptInterface
    fun setKeepAwake(mode: Any?): Boolean {
        if (!activity.isTrustedPage()) return false
        val on = when (mode) {
            is Boolean -> mode
            is String -> mode == "on" || mode == "true" || mode == "1"
            is Number -> mode.toInt() != 0
            else -> false
        }
        return try {
            ui {
                if (on) activity.window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else activity.window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
            true
        } catch (e: Exception) {
            false
        }
    }

    /* ==================================================================== 下载 */

    /**
     * 异步下载。完成后回调 `__cpNative.download({reqId, ok, uri, name})`。
     *
     * 为什么用 `DownloadManager` 而不是自己写流：
     *   · 断网自动重试、通知栏进度、通知点击打开，这些都是白送的
     *   · 系统下载目录里的文件用户能找到（自己写流很容易落到 App 私有目录，
     *     用户下了却"找不到文件"）
     */
    @JavascriptInterface
    fun downloadFile(reqId: String?, url: String?, name: String?) {
        if (!activity.isTrustedPage()) {
            emit("download", JSONObject().put("reqId", reqId ?: "").put("ok", false).put("error", "untrusted"))
            return
        }
        val target = (url ?: "").trim()
        if (target.isEmpty()) {
            emit("download", JSONObject().put("reqId", reqId ?: "").put("ok", false).put("error", "empty_url"))
            return
        }
        ui {
            try {
                Downloader.enqueue(activity, target, name ?: "", reqId ?: "")
            } catch (e: Exception) {
                emit("download", JSONObject().put("reqId", reqId ?: "").put("ok", false).put("error", e.message ?: "error"))
            }
        }
    }

    /* ==================================================================== 选文件 */

    /**
     * 异步选文件。回调 `__cpNative.filePicked({reqId, uris:[], names:[]})`。
     *
     * `accept` 是逗号分隔的 MIME / 扩展名（网页 `<input accept>` 的原样值）。
     * `multiple` 决定单选还是多选。
     */
    @JavascriptInterface
    fun pickFile(reqId: String?, accept: String?, multiple: Boolean) {
        if (!activity.isTrustedPage()) {
            emit("filePicked", JSONObject().put("reqId", reqId ?: "").put("uris", JSONArray()))
            return
        }
        ui { activity.launchFilePicker(reqId ?: "", accept ?: "", multiple) }
    }

    /* ==================================================================== 实时通道 */

    @JavascriptInterface
    fun isRealtimeEnabled(): Boolean =
        activity.isTrustedPage() && RealtimeService.isEnabled(context)

    /** 网页开关实时通道（前台服务 + WS） */
    @JavascriptInterface
    fun setRealtimeEnabled(on: Boolean): Boolean {
        if (!activity.isTrustedPage()) return false
        RealtimeService.setEnabled(context, on)
        ui {
            if (on) RealtimeService.start(context) else RealtimeService.stop(context)
        }
        return true
    }

    /** 网页心跳：告诉原生"页面还活着"（前台服务据此决定要不要弹通知） */
    @JavascriptInterface
    fun noticeHeartbeat() {
        if (!activity.isTrustedPage()) return
        AppState.setForeground(true)
    }

    /**
     * 采一次环境指纹（打卡成功后由网页调用）。
     *
     * ## 为什么由网页触发，而不是原生自己判断
     *
     * "签到成功"这件事只有网页知道（是它调的 `/checkin/self`）。
     * 原生要自己判断就得去轮询签到记录，既慢又容易重复。
     * 网页在成功回调里喊一嗓子，最直接。
     *
     * ## 为什么立刻返回
     *
     * 采集里有 BLE 扫描（约 2.5 秒）。如果同步做，会把网页的主线程/桥线程
     * 卡住，用户看到的是"签到成功后页面卡一下"。所以这里只负责派发，
     * 结果通过 WorkerLog 留痕，不上报给网页 —— 它本来也不需要知道结果。
     *
     * @param activityId 活动 id
     * @param windowKind `in`（签到）/ `out`（签退）
     */
    /**
     * 触觉反馈（打卡成功/失败时由网页调用）。
     *
     * @param kind `success` 或 `failure`
     */
    /**
     * 申请采集所需权限（定位 / 蓝牙扫描 / 附近 WiFi）。
     *
     * 必须由**用户手势**触发（网页在"开启签到提醒"按钮里调），
     * 否则 Android 会静默忽略申请。之前这些权限只检查不申请，
     * 导致采集在 Android 12+ 上永远缺权限。
     */
    @JavascriptInterface
    fun requestPresencePermissions(): Boolean {
        if (!activity.isTrustedPage()) return false
        return try {
            activity.ensurePresencePermissions()
            true
        } catch (e: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun haptic(kind: String?) {
        if (!activity.isTrustedPage()) return
        try {
            when (kind) {
                "failure" -> Haptics.failure(context)
                else -> Haptics.success(context)
            }
        } catch (e: Exception) {
            // 触觉失败不影响任何主流程
        }
    }

    @JavascriptInterface
    fun sampleEnv(activityId: String?, windowKind: String?) {
        if (!activity.isTrustedPage()) return
        val host = context
        AppScope.io.launch {
            try {
                EnvSampler.sample(host, activityId, windowKind)
            } catch (e: Exception) {
                WorkerLog.add(host, "env: 桥调用异常 ${e.message}")
            }
        }
    }

    /**
     * 后台可靠性诊断（设置页展示）。
     *
     * 排查"后台任务为什么没跑"用时最久，而系统其实知道原因 ——
     * Android 16 的 `getPendingJobReasons` 把它开放出来了。
     */
    @JavascriptInterface
    fun bgDiag(): String = if (!activity.isTrustedPage()) "{}" else try {
        BackgroundDiag.snapshot(context).toString()
    } catch (e: Exception) {
        JSONObject().put("error", e.message ?: "unknown").toString()
    }

    @JavascriptInterface
    fun workerLogs(): String = if (!activity.isTrustedPage()) "" else WorkerLog.dump(context)

    @JavascriptInterface
    fun clearWorkerLogs(): Boolean {
        if (!activity.isTrustedPage()) return false
        WorkerLog.clear(context)
        return true
    }

    @JavascriptInterface
    fun isAccessibilityEnabled(): Boolean = false

    /* ==================================================================== 日历 */

    @JavascriptInterface
    fun calendarStatus(): String = if (!activity.isTrustedPage()) "{}" else JSONObject().apply {
        put("enabled", CalendarSync.isEnabled(context))
        put("granted", CalendarSync.hasPermission(context))
        put("lastSyncAt", CalendarSync.lastSyncAt(context))
    }.toString()

    @JavascriptInterface
    fun setCalendarEnabled(on: Boolean): Boolean {
        if (!activity.isTrustedPage()) return false
        CalendarSync.setEnabled(context, on)
        if (on) ui { CalendarSync.requestPermissionIfNeeded(activity) }
        return true
    }

    /** 立刻同步（网页点"同步"按钮）。返回 false 表示没有权限或没启用 */
    @JavascriptInterface
    fun syncCalendarNow(): Boolean {
        if (!activity.isTrustedPage()) return false
        if (!CalendarSync.hasPermission(context)) {
            ui { CalendarSync.requestPermissionIfNeeded(activity) }
            return false
        }
        ui { CalendarSync.syncNow(activity, manual = true) }
        return true
    }

    /** 静默同步（进设置页时顺手做一次，失败不提示） */
    @JavascriptInterface
    fun syncCalendarSilently(): Boolean {
        if (!activity.isTrustedPage()) return false
        if (!CalendarSync.isEnabled(context) || !CalendarSync.hasPermission(context)) return false
        CalendarSync.syncNow(activity, manual = false)
        return true
    }

    /* ==================================================================== 通知 */

    /**
     * 通知状态。
     *
     * 两个维度分开报，因为它们的修复路径不同：
     *   · `permission`  —— 运行时权限没授予 → 需要弹系统授权框
     *   · `channelEnabled` —— 权限有了但用户在系统里关掉了本应用通知
     *                        → 只能跳系统设置
     * 只报一个 `granted` 的话，设置页无法告诉用户"到底该点哪里"。
     */
    @JavascriptInterface
    fun notifyState(): String = if (!activity.isTrustedPage()) "{}" else JSONObject().apply {
        put("permission", NotifyHelper.hasPermission(context))
        put("channelEnabled", notificationsEnabled())
        put("granted", NotifyHelper.canNotify(context))
        put("channel", NotifyHelper.CHANNEL_ID)
        /**
         * 强通知（Live Updates / promoted ongoing）能力。
         *
         * 三个都要看：
         *   · `liveSupported` —— 系统版本够不够（API 36+）
         *   · `promotedAllowed` —— 用户没在设置里关掉本应用的强通知
         *   · `sdk` —— 排障时直接看系统版本，比猜快
         */
        put("liveSupported", android.os.Build.VERSION.SDK_INT >= 36)
        put("promotedAllowed", promotedAllowed())
        put("sdk", android.os.Build.VERSION.SDK_INT)
    }.toString()

    /**
     * 系统是否允许本应用发 promoted 通知。
     *
     * API 36 起才有这个方法；低版本直接 false（连"被禁"都谈不上）。
     */
    private fun promotedAllowed(): Boolean {
        if (android.os.Build.VERSION.SDK_INT < 36) return false
        return try {
            (context.getSystemService(android.content.Context.NOTIFICATION_SERVICE)
                as android.app.NotificationManager).canPostPromotedNotifications()
        } catch (e: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun requestNotificationPermission(): Boolean {
        if (!activity.isTrustedPage()) return false
        if (Build.VERSION.SDK_INT < 33) return true
        ui { NotifyHelper.requestPermission(activity) }
        return true
    }

    /* ==================================================================== 更新 */

    /**
     * 检查更新。
     *
     * `manual=true` 时无论有没有新版本都给一次反馈（Toast）——
     * 用户主动点的按钮必须有回应，哪怕回应是"已是最新"。
     */
    @JavascriptInterface
    fun checkUpdate(manual: Boolean): Boolean {
        if (!activity.isTrustedPage()) return false
        ui { UpdateChecker.check(activity, manual) }
        return true
    }

    /* ==================================================================== 会话 */

    /**
     * 把网页侧 accessToken 交给原生，换一条独立会话。
     *
     * **这是后台通知能不能工作的关键一步。**
     * 网页的 token 在 localStorage 里，原生读不到，且只有 15 分钟。
     * 登录成功后网页调一次这个方法，原生就有了自己的 refresh（30 天），
     * 后台轮询不再依赖 WebView 是否还开着。
     *
     * 必须异步：要发一次 HTTP。完成后回调 `__cpNative.session({ok})`。
     */
    @JavascriptInterface
    fun adoptSession(accessToken: String?, reqId: String?) {
        if (!activity.isTrustedPage()) {
            emit("session", JSONObject().put("reqId", reqId ?: "").put("ok", false))
            return
        }
        val token = (accessToken ?: "").trim()
        if (token.isEmpty()) {
            emit("session", JSONObject().put("reqId", reqId ?: "").put("ok", false).put("error", "empty"))
            return
        }

        /**
         * **已经有会话就直接返回成功，不重复换。**
         *
         * 网页侧现在会在三个时机调用本方法（登录 / SSO 回调 / 启动时
         * 已登录），而 `refreshMe()` 在切身份、改密码后也会跑 ——
         * 不去重的话 `platform_session` 会被同一台设备刷出一串会话，
         * 「登录设备」列表变成几十条一模一样的记录。
         *
         * 去重的语义是「我有没有后台凭证」，而不是「这个 token 我见没见过」：
         *   · 有 → 什么都不用做（后台本来就能跑）
         *   · 没有 → 换一条（首次登录、登出后重登、会话被服务端吊销后自愈）
         */
        if (TokenStore.hasSession()) {
            emit("session", JSONObject().put("reqId", reqId ?: "").put("ok", true).put("skipped", true))
            return
        }

        val appCtx = context
        AppScope.io.launch {
            val ok = ApiClient.adoptWebToken(appCtx, token)
            emit("session", JSONObject().put("reqId", reqId ?: "").put("ok", ok))
        }
    }

    /**
     * 强制重建后台会话（设置页「重新建立」按钮）。
     *
     * 与 `adoptSession` 的区别只在于**先清空本地凭证**。
     * 什么时候需要：本地还留着一条 refresh，但服务端那边已经失效了
     * （比如在另一台设备上点了「退出所有设备」）。
     * 此时 `hasSession()` 仍为 true，普通 adopt 会跳过，只能强制重建。
     */
    @JavascriptInterface
    fun rebuildSession(accessToken: String?, reqId: String?) {
        if (!activity.isTrustedPage()) {
            emit("session", JSONObject().put("reqId", reqId ?: "").put("ok", false))
            return
        }
        val token = (accessToken ?: "").trim()
        if (token.isEmpty()) {
            emit("session", JSONObject().put("reqId", reqId ?: "").put("ok", false).put("error", "empty"))
            return
        }
        TokenStore.clear()
        val appCtx = context
        AppScope.io.launch {
            val ok = ApiClient.adoptWebToken(appCtx, token)
            emit("session", JSONObject().put("reqId", reqId ?: "").put("ok", ok).put("rebuilt", true))
        }
    }

    /** 原生主动注销 App 那条会话（网页登出时调） */
    @JavascriptInterface
    fun clearSession(): Boolean {
        if (!activity.isTrustedPage()) return false
        TokenStore.clear()
        RealtimeService.stop(context)
        return true
    }

    /** 原生侧是否已有可用的后台会话（设置页用来提示"后台通知未启用"） */
    @JavascriptInterface
    fun hasSession(): Boolean = activity.isTrustedPage() && TokenStore.hasSession()

    /* ==================================================================== 内部 */

    private fun notificationsEnabled(): Boolean {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return nm.areNotificationsEnabled()
    }

    /* ================================================================ 扩展原生能力 */

    /** 调用系统原生分享面板分享文本（如活动链接、课表摘要） */
    @JavascriptInterface
    fun shareText(title: String?, text: String?): Boolean {
        if (!activity.isTrustedPage()) return false
        val body = (text ?: "").trim()
        if (body.isEmpty()) return false
        val subject = (title ?: "").trim()
        ui {
            try {
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    if (subject.isNotEmpty()) putExtra(Intent.EXTRA_SUBJECT, subject)
                    putExtra(Intent.EXTRA_TEXT, body)
                }
                activity.startActivity(Intent.createChooser(intent, subject.ifEmpty { "分享" }))
            } catch (_: Exception) {
                /* 无可用分享目标时静默忽略 */
            }
        }
        return true
    }

    /** 临时调节当前窗口屏幕亮度（0.05..1.0 用于亮码扫码；传负数恢复系统自动亮度） */
    @JavascriptInterface
    fun setScreenBrightness(level: Float): Boolean {
        if (!activity.isTrustedPage()) return false
        ui {
            val lp = activity.window.attributes
            lp.screenBrightness = if (level < 0f) {
                android.view.WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            } else {
                level.coerceIn(0.05f, 1.0f)
            }
            activity.window.attributes = lp
        }
        return true
    }

    /** 前端完成签到或调课后立即触发桌面 Glance 小组件刷新 */
    @JavascriptInterface
    fun refreshWidgetsNow(): Boolean {
        if (!activity.isTrustedPage()) return false
        val appCtx = context.applicationContext
        AppScope.io.launch {
            runCatching { WidgetData.refresh(appCtx) }
        }
        return true
    }

    /** 在 UI 线程执行（`@JavascriptInterface` 方法不在 UI 线程上） */
    private inline fun ui(crossinline block: () -> Unit) {
        activity.runOnUiThread { block() }
    }

    /* ==================================================================== 原生扫码 */

    /**
     * 拉起原生 WeChatQRCode 扫码页（BRIDGE_VERSION >= 3）。
     *
     * 相机权限/预览/手电/触摸缩放/生命周期由开源套件
     * jenly1314/WeChatQRCode:wechat-qrcode-scanning 负责；结果通过 `qr` 事件回传。
     * 返回 false 表示未信任页面或请求无效，网页继续走 Web WASM。
     */
    @JavascriptInterface
    fun startQrScan(reqId: String?): Boolean {
        if (!activity.isTrustedPage()) return false
        val id = reqId?.trim().orEmpty()
        if (id.isEmpty() || id.length > 80) return false
        ui { activity.startNativeQrScan(id) }
        return true
    }

    /** 关闭当前原生扫码页（网页弹窗关闭/组件卸载时调用）。 */
    @JavascriptInterface
    fun stopQrScan(reqId: String?): Boolean {
        if (!activity.isTrustedPage()) return false
        val id = reqId?.trim().orEmpty()
        if (id.isEmpty()) return false
        ui { activity.stopNativeQrScan(id) }
        return true
    }

    /* ==================================================================== 扫码反馈 */

    /**
     * 扫码结果反馈（BRIDGE_VERSION >= 4）：原生扫码页打开时显示页内浮层并振动，
     * 关闭时由 MainActivity 振动；页面自身同时显示 Web 浮窗（个人扫码主路径）。
     */
    @JavascriptInterface
    fun qrFeedback(kind: String?, message: String?): Boolean {
        if (!activity.isTrustedPage()) return false
        val text = message?.trim().orEmpty()
        if (text.isEmpty()) return false
        val k = when (kind) {
            "success", "warning", "error", "info" -> kind
            else -> "info"
        }
        ui { activity.showNativeScanFeedback(k, text.take(120)) }
        return true
    }

    /**
     * 回调网页的异步结果。
     *
     * 用 `evaluateJavascript` 而不是重新发明一套：它保证在 WebView 的
     * JS 线程里执行，且不需要拼一个全局函数名。
     * 事件名与网页 `events.ts` 的 `NATIVE_EVENTS` 一致。
     */
    fun emit(event: String, payload: JSONObject) {
        val js = "(function(){try{var h=window.__cpNative&&window.__cpNative.$event;" +
            "if(typeof h==='function')h($payload);}catch(e){}})()"
        activity.runOnUiThread { activity.hostWebView().evaluateJavascript(js, null) }
    }
}
