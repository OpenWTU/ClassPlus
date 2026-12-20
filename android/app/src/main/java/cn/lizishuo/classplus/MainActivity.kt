package cn.lizishuo.classplus

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import android.os.Bundle
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.View
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.launch
import java.io.File

/**
 * ClassPlus Android 壳。
 *
 * ## 它只做四件事，其余全在网页里
 *
 * 1. **把系统能力接进 WebView**：相机 / 定位 / 文件选择 / 下载 / 通知 / 日历 / 更新
 * 2. **给网页一个可信的 JS 桥**（只对站内页面生效）
 * 3. **改掉 WebView 的三个致命缺失**：`onPermissionRequest`（相机）、
 *    `onShowFileChooser`（上传）、`DownloadListener` + 多窗口（下载 / 外链）
 * 4. **保证"返回键先关弹窗、再退页面"**
 *
 * ## 信任模型（旧壳做对了，这里原样继承）
 *
 * - `IN_APP_HOSTS`：从 `BuildConfig.BASE_URL` 推导，决定"这个页面能不能拿 JS 桥"
 * - `SSO_NAV_HOSTS`：只有统一认证域名，**只喂给导航白名单**
 *
 * 两者必须分开：把 IdP 域名放进 `IN_APP_HOSTS`，等于 Casdoor 登录页（及其上
 * 任何第三方脚本）都能调 `downloadFile` / `openExternal`。这是最容易被
 * "为了登录方便"而搞坏的一处。
 */
class MainActivity : AppCompatActivity() {

    companion object {
        val BASE_URL: String = BuildConfig.BASE_URL.trimEnd('/') + "/"

        /** 站内域名（从 BASE_URL 推导，不手工维护第二份） */
        val IN_APP_HOSTS: Array<String> = run {
            val host = Uri.parse(BASE_URL).host ?: ""
            if (host.isEmpty()) arrayOf() else arrayOf(host)
        }

        /** SSO 域名：只给导航白名单，**不给** JS 桥 */
        val SSO_NAV_HOSTS: Array<String> = arrayOf(BuildConfig.SSO_HOST.trim())
            .filter { it.isNotEmpty() }
            .toTypedArray()

        private const val BACK_TWICE_MS = 2000L

        /**
         * 通知/小组件带过来的站内路径。
         * 与 `NotifyHelper.openApp()` 写入的 key 必须一致 —— 两边写死字符串
         * 是这类功能最容易断的地方，所以提到常量里，只用这一处。
         */
        private const val KEY_NOTIFY_STATE = "notify_state_reported"
        private const val KEY_ASKED_EXACT_ALARM = "asked_exact_alarm"

        const val EXTRA_OPEN_PATH = "open_path"

        /**
         * 点开的是哪条通知。由 `NotifyHelper.openApp()` 写入，
         * `MainActivity` 读到后调 `POST /notices/mark-read` 把到这条为止的都标已读。
         */
        const val EXTRA_NOTICE_ID = "notice_id"

        /**
         * 私有标记：证明这个 Intent 是我们自己（通知 PendingIntent）构造的。
         *
         * 外部 App 无法猜到这个键名与语义的组合（即使猜到了，
         * `referrer` 也会暴露它的包名）。见 `isSelfLaunched()`。
         */
        const val EXTRA_FROM_SELF = "cp_self_launch_v1"
    }

    private lateinit var webView: WebView
    private lateinit var progress: ProgressBar
    private lateinit var errorPanel: View
    private lateinit var errorText: TextView

    /** 当前页面 host（用于 `isTrustedPage()`） */
    @Volatile private var currentPageHost: String? = null
    @Volatile private var currentPageScheme: String? = null

    /**
     * 正在等待结果的文件选择。
     *
     * ## 为什么用 sealed class 而不是三个散落字段
     *
     * 原来这里是 `fileChooserCallback` + `pendingPickReqId` + `pendingPickMultiple`
     * 三个字段，分别服务两条路径（网页 `<input type=file>` 与桥 `pickFile`）。
     * 三者必须**同时正确**才不会串线，而它们的生命周期又分散在
     * `onShowFileChooser` / `launchFilePicker` / `onActivityResult` 三处。
     *
     * 现在收敛成一个"当前待办"：要么是网页的回调，要么是桥的 reqId，
     * 不可能同时是两个。类型上排除了非法状态。
     */
    private sealed interface PendingFilePick {
        /** 来自 `WebChromeClient.onShowFileChooser`（网页 `<input type=file>`） */
        data class ForWeb(val callback: ValueCallback<Array<Uri>>) : PendingFilePick
        /** 来自 `JsBridge.pickFile`（桥调用，结果走 `filePicked` 事件） */
        data class ForBridge(val reqId: String) : PendingFilePick
    }

    private var pendingFilePick: PendingFilePick? = null

    /**
     * 作废当前挂起的文件选择。
     *
     * 网页回调必须收到 null（否则 `<input>` 永远卡在"选择中"），
     * 桥请求必须收到空结果（否则网页要等满 5 分钟超时）。
     * 新的选择请求覆盖旧的之前必须先走这里。
     */
    private fun cancelPendingFilePick() {
        when (val pending = pendingFilePick) {
            is PendingFilePick.ForWeb -> pending.callback.onReceiveValue(null)
            is PendingFilePick.ForBridge -> emitPicked(pending.reqId, null)
            null -> Unit
        }
        pendingFilePick = null
    }

    /** 定位：系统权限 + WebView 二次授权，两级都要过 */
    private var geoCallback: GeolocationPermissions.Callback? = null
    private var geoOrigin: String? = null

    /** 相机权限请求的来源（`onPermissionRequest` 的回调） */
    private var pendingPermissionRequest: PermissionRequest? = null

    private var lastBackAt = 0L
    private val mainHandler = Handler(Looper.getMainLooper())
    private val updateCheckRunnable = Runnable { UpdateChecker.checkSilently(this) }

    private val askLocation = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { result ->
        val granted = result[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            result[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        val cb = geoCallback
        val origin = geoOrigin
        geoCallback = null
        geoOrigin = null
        if (cb != null && origin != null) cb.invoke(origin, granted, false)
    }

    /**
     * 「附近设备」权限（蓝牙扫描 + 附近 WiFi）。
     *
     * ## 为什么必须有这一步（2026-12-09 修）
     *
     * `PresenceCollector` 与 `EnvSampler` 都在用 `checkSelfPermission` 判断
     * `BLUETOOTH_SCAN` / `NEARBY_WIFI_DEVICES`，但**全工程从没有地方申请过它们**
     * ——只有 `POST_NOTIFICATIONS` 和 `CALENDAR` 有对应的 requestPermissions。
     *
     * 后果：Android 12+ 上 `hasBlePermission()` 恒为 false，
     * 到场采集里的 BLE 分支永远走"缺少权限"，
     * `EnvSampler` 的 BLE 那一段直接返回空数组。
     * 这正是排障记录里反复出现的"采集静默失败"。
     *
     * ## 为什么和定位一起申请
     *
     * 采集链路要三样：定位（GPS 距离）、蓝牙（信标）、附近 WiFi（BSSID）。
     * 分成两次弹窗会让用户点两次、且中间容易误解为"又要一次权限"。
     * 一次性申请，拒绝的项各自降级（代码里每路都有独立判定）。
     */
    private val askNearby = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { result ->
        val ble = result[Manifest.permission.BLUETOOTH_SCAN] == true
        val wifi = result[Manifest.permission.NEARBY_WIFI_DEVICES] == true
        WorkerLog.add(this, "permission: 蓝牙扫描=$ble 附近WiFi=$wifi")
    }

    /**
     * 按当前系统版本挑出"附近设备"需要的权限名。
     *
     * - Android 12（31）+：`BLUETOOTH_SCAN`
     * - Android 13（33）+：再加 `NEARBY_WIFI_DEVICES`
     * - 更低版本：蓝牙扫描走 `ACCESS_FINE_LOCATION`（已由 askLocation 覆盖）
     */
    private fun nearbyPermissions(): Array<String> {
        val list = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= 31) list += Manifest.permission.BLUETOOTH_SCAN
        if (Build.VERSION.SDK_INT >= 33) list += Manifest.permission.NEARBY_WIFI_DEVICES
        return list.filter {
            checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
        }.toTypedArray()
    }

    /**
     * 确保采集所需的权限。
     *
     * 由网页在"开启签到提醒/开始采集"时通过桥调用 —— 必须在用户手势内，
     * 否则系统会静默忽略（Android 对后台申请权限的限制）。
     */
    fun ensurePresencePermissions() {
        val missing = mutableListOf<String>()
        // 定位：没有它 GPS 距离与 WiFi 扫描（低版本）都拿不到
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            missing += Manifest.permission.ACCESS_FINE_LOCATION
            missing += Manifest.permission.ACCESS_COARSE_LOCATION
        }
        missing += nearbyPermissions()

        if (missing.isEmpty()) {
            WorkerLog.add(this, "permission: 采集所需权限已齐")
            return
        }
        try {
            askNearby.launch(missing.toTypedArray())
        } catch (e: Exception) {
            WorkerLog.add(this, "permission: 申请失败 ${e.message}")
        }
    }

    private val askCamera = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val req = pendingPermissionRequest
        pendingPermissionRequest = null
        if (req == null) return@registerForActivityResult
        if (granted) {
            req.grant(req.resources)
        } else {
            // 拒绝就明确拒绝。不 reject 会让网页的 getUserMedia 永远挂着。
            req.deny()
        }
    }

    /**
     * 文件选择的唯一入口。
     *
     * ## 为什么统一成一个 launcher
     *
     * 网页的 `<input type=file>` 和桥的 `pickFile` 走的是**同一件事**
     * （拉起系统选择器、拿回 URI），差别只在结果怎么交回去。
     * 原来写成两条 `startActivityForResult` 分支，各自维护 requestCode
     * 和回调字段，是重复状态。
     *
     * ## 为什么必须用 ActivityResultContract
     *
     * `startActivityForResult` 在 API 36 已废弃；更重要的是
     * Contract 版本**能在进程被回收后恢复结果投递** ——
     * 用户在选择器里挑文件时系统内存紧张杀掉本进程，
     * 回来时旧写法会永远收不到结果（界面卡在"选择中"），
     * Contract 版由系统重新投递。
     */
    private val askFile = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val pending = pendingFilePick ?: return@registerForActivityResult
        pendingFilePick = null

        /**
         * 用 `FileChooserParams.parseResult` 而不是自己拼 data/clipData ——
         * 它处理了 `EXTRA_ALLOW_MULTIPLE`、多选的 `ClipData`、以及各 ROM 上
         * `data` 与 `clipData` 填哪个的差异。
         */
        val uris: List<Uri>? = if (result.resultCode == RESULT_OK && result.data != null) {
            try {
                WebChromeClient.FileChooserParams
                    .parseResult(result.resultCode, result.data)
                    ?.filterNotNull()
                    ?.takeIf { it.isNotEmpty() }
            } catch (e: Exception) {
                result.data?.data?.let { listOf(it) }
            }
        } else {
            null
        }

        when (pending) {
            // 网页：交回 ValueCallback。取消必须给 null，否则下次点击永久卡死
            is PendingFilePick.ForWeb -> pending.callback.onReceiveValue(uris?.toTypedArray())
            // 桥：发 `filePicked` 事件
            is PendingFilePick.ForBridge -> emitPicked(pending.reqId, uris)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        AppState.init(this)
        TokenStore.init(this)

        /**
         * 真正的 edge-to-edge。
         *
         * 不做这件事的后果（2026-12-08 真机上看到的三处）：
         *   ① 状态栏被 `colorPrimaryDark` 涂成深蓝，跟白色的页面顶栏完全不同色
         *   ② 系统**已经**为底部导航条预留了空间，而网页又按安全区加了一遍
         *      → 底栏下面多出一段空白
         *   ③ 网页顶栏永远拿不到 `--cp-safe-top`（系统替它让了位，所以看不出问题，
         *      但一旦换成 iOS 主屏或全屏手势模式就顶到摄像头下面去了）
         *
         * 开启之后，系统不再代为让位，网页的 `--cp-safe-top/bottom` 才是唯一权威。
         */
        WindowCompat.setDecorFitsSystemWindows(window, false)

        setContentView(R.layout.activity_main)
        webView = findViewById(R.id.webview)
        progress = findViewById(R.id.progress)
        errorPanel = findViewById(R.id.error_panel)
        errorText = findViewById(R.id.error_text)

        // 加载失败面板的重试：整页重来，而不是 webView.reload() ——
        // reload 会复用已失败的缓存策略，经常"重试也没用"
        findViewById<android.widget.Button>(R.id.error_retry).setOnClickListener {
            errorPanel.visibility = View.GONE
            webView.loadUrl(BASE_URL)
        }

        pageDark = lastKnownPageDark()
        applySystemBars()
        configureWebView()
        installInsetsListener()

        webView.loadUrl(targetUrl(intent))
        markNoticeReadIfNeeded(intent)

        /**
         * 通知权限：**必须在启动时确保**。
         *
         * Android 13 起 `POST_NOTIFICATIONS` 是运行时权限，不申请就永远未授予，
         * 而 `notify()` 不会报错 —— 通知被系统静默丢弃。
         * 之前这个权限一次都没被请求过（只定义在桥里，网页从没调），
         * 结果所有通知在 Android 13+ 上全部不可见。
         */
        NotifyHelper.ensurePermission(this)
        reportNotifyStateIfChanged()
        ensureExactAlarmOnce()

        // 预测性返回（Android 13+）：注册成功后 onKeyDown 不再处理 BACK
        setupBackDispatcher()

        // 保底轮询：15 分钟一次（WorkManager 的系统下限），开机后由 BootReceiver 恢复
        PollWorker.schedule(this)
        // 实时通知（前台服务）按用户开关决定是否启动
        if (RealtimeService.isEnabled(this)) RealtimeService.start(this)
        // 版本检查放到页面加载完之后，不抢首屏
        mainHandler.postDelayed(updateCheckRunnable, 8000)
    }

    /**
     * 精确闹钟授权：**只问一次**。
     *
     * Android 12+ 起 `SCHEDULE_EXACT_ALARM` 要用户自己去系统里允许。
     * 没有它我们仍会发提醒（退化成不精确，Doze 里可能晚几分钟），
     * 但"窗口开放前 1 分钟叫醒"就做不到 —— 而签到这件事差 5 分钟就废了。
     *
     * 为什么自动跳一次而不是等用户去设置页找：31 人的班里没人会去找。
     * 但**只跳一次**（记标记），否则每次启动都弹系统页会很烦。
     */
    private fun ensureExactAlarmOnce() {
        try {
            if (android.os.Build.VERSION.SDK_INT < 31) return
            if (CheckinAlarm.canScheduleExact(this)) return
            if (!NotifyHelper.canNotify(this)) return // 连通知都没开，先别谈精确唤醒

            val prefs = getSharedPreferences("cp_app", MODE_PRIVATE)
            if (prefs.getBoolean(KEY_ASKED_EXACT_ALARM, false)) return
            prefs.edit().putBoolean(KEY_ASKED_EXACT_ALARM, true).apply()

            val intent = android.content.Intent(
                android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                android.net.Uri.parse("package:$packageName"),
            )
            startActivity(intent)
            WorkerLog.add(this, "精确闹钟：已跳转系统授权页")
        } catch (e: Exception) {
            WorkerLog.add(this, "精确闹钟：无法跳转授权页 ${e.message}")
        }
    }

    /**
     * 把"这台设备能不能弹通知"上报一次（只在状态变化时）。
     *
     * 服务端此前对设备的通知状态**完全不可见**：`canNotify` 为 false 时
     * 客户端静默跳过，用户只说"没收到"。有了这条日志，后台能直接回答
     * "是他关了通知，还是我们没发"。
     */
    private fun reportNotifyStateIfChanged() {
        try {
            val canNotify = NotifyHelper.canNotify(this)
            val granted = NotifyHelper.hasPermission(this)
            val state = "$canNotify/$granted"
            val prefs = getSharedPreferences("cp_app", MODE_PRIVATE)
            if (prefs.getString(KEY_NOTIFY_STATE, null) == state) return
            prefs.edit().putString(KEY_NOTIFY_STATE, state).apply()

            Thread {
                try {
                    kotlinx.coroutines.runBlocking {
                        ApiClient.reportLog(
                            org.json.JSONObject().apply {
                                put("kind", "notify_state")
                                put("message", if (canNotify) "通知可用" else "通知不可用")
                                put("appVersionCode", AppInfo.versionCode(this@MainActivity))
                                put("deviceId", AppInfo.deviceId(this@MainActivity))
                                put("hostKind", "android_shell")
                                put(
                                    "detail",
                                    org.json.JSONObject().apply {
                                        put("canNotify", canNotify)
                                        put("permissionGranted", granted)
                                    },
                                )
                            },
                        )
                    }
                } catch (_: Exception) {
                    /* 上报失败不影响启动 */
                }
            }.start()
        } catch (_: Exception) {
            /* 取不到状态就不报 */
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        /*
         * 不设 `databaseEnabled`（WebSQL）。
         * 该 API 在 API 33 起废弃、WebSQL 从 Chromium 起就已移除，
         * 设成 true 也只是个空调用。网页用的是 localStorage +
         * IndexedDB，`domStorageEnabled` 已覆盖前者，后者默认可用。
         */
        settings.setSupportZoom(false)
        settings.builtInZoomControls = false
        settings.loadWithOverviewMode = true
        settings.useWideViewPort = true
        settings.javaScriptCanOpenWindowsAutomatically = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = true
        settings.setGeolocationEnabled(true)
        // UA 末尾追加标记供网页识别 App。
        // ⚠️ 绝不带版本号：lib/device.ts 把 UA 哈希进 deviceId，
        //    版号进 UA 等于每次升级都换 deviceId，设备风控天天误报新设备。
        settings.userAgentString = settings.userAgentString + " ClassPlusApp/1.0"

        CookieManager.getInstance().setAcceptCookie(true)

        /**
         * 关掉 WebView 的"算法暗化"。
         *
         * 本站在 `styles.css` 里自己实现了完整的暗色主题（`.dark` 类 + `prefers-color-scheme`
         * 预热脚本）。开启算法暗化后 WebView 会再反色一遍 ——
         * 结果是暗色模式下发灰、蓝色变紫，看起来像显示器坏了。
         *
         * 算法暗化只该用于"完全没做暗色适配"的页面。
         */
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, false)
        }

        val bridge = JsBridge(this)
        webView.addJavascriptInterface(bridge, "ClassPlusNative")
        // 供 onApplyWindowInsets 回写安全区
        webView.setTag(R.id.tag_bridge, bridge)

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                val scheme = url.scheme?.lowercase() ?: return false

                /*
                 * 非 http(s) 一律交给系统。
                 * 旧壳在这里 `url.host ?: return false` 是错的 —— `tel:` / `mailto:`
                 * 没有 host，交回 WebView 会得到 ERR_UNKNOWN_URL_SCHEME 白屏。
                 */
                if (scheme != "http" && scheme != "https") {
                    return openExternal(url.toString(), scheme)
                }

                val host = url.host ?: return false
                // 站内 + SSO 留在 WebView；其余跳系统浏览器
                return if (isTrustedHost(host) || isSsoHost(host)) false else openExternal(url.toString(), scheme)
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                val parsedPage = url?.let { runCatching { Uri.parse(it) }.getOrNull() }
                currentPageHost = parsedPage?.host
                currentPageScheme = parsedPage?.scheme?.lowercase()
                progress.visibility = View.VISIBLE
                errorPanel.visibility = View.GONE
            }

            override fun onPageFinished(view: WebView, url: String?) {
                val parsedPage = url?.let { runCatching { Uri.parse(it) }.getOrNull() }
                currentPageHost = parsedPage?.host
                currentPageScheme = parsedPage?.scheme?.lowercase()
                progress.visibility = View.GONE
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                // 只处理主框架：子资源失败不该占满整屏
                if (!request.isForMainFrame) return
                errorText.text = getString(R.string.load_failed, error.description)
                errorPanel.visibility = View.VISIBLE
            }

            /**
             * 渲染进程被杀（低内存最常见）→ 重建。
             * 不处理的话 WebView 会变成一块白板，且不会再恢复。
             */
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Toast.makeText(this@MainActivity, R.string.renderer_gone, Toast.LENGTH_LONG).show()
                recreate()
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, newProgress: Int) {
                progress.progress = newProgress
            }

            /**
             * ① 相机 / 麦克风放行。
             *
             * **没有这个钩子，`getUserMedia` 在 WebView 里必然被拒** ——
             * 扫码签到、反向扫码、拍照上传全部失效，而且网页拿到的错误是
             * "NotAllowedError"，看起来像用户自己关了权限。
             *
             * `onPermissionRequest` 的 `request.resources` 是网页申请的集合，
             * 必须原样 grant 回去（只 grant 一部分会让整个请求失败）。
             */
            override fun onPermissionRequest(request: PermissionRequest) {
                if (!isTrustedPage()) {
                    request.deny()
                    return
                }
                val needsCamera = request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                if (!needsCamera) {
                    // 只放行摄像头（本项目不用麦克风）
                    request.deny()
                    return
                }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(request.resources)
                } else {
                    pendingPermissionRequest = request
                    askCamera.launch(Manifest.permission.CAMERA)
                }
            }

            /**
             * ② 文件选择（网页 `<input type=file>`）。
             *
             * 没有它，网盘上传点下去**毫无反应** —— 没有任何报错，
             * 用户只会反复点。
             *
             * 取消时必须 `onReceiveValue(null)`：漏了这一步，
             * `ValueCallback` 永远不返回，下一次点击会永久卡死。
             */
            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams,
            ): Boolean {
                /**
                 * 上一次还没结果就又来一次：把旧的作废。
                 * 网页的 `ValueCallback` 不返回会让那个 `<input>` 永远处于
                 * "选择中"，后续点击全部无声无息。
                 */
                cancelPendingFilePick()
                pendingFilePick = PendingFilePick.ForWeb(callback)

                /**
                 * 纯图片请求优先走**系统 Photo Picker**（`ACTION_PICK_IMAGES`）。
                 *
                 * ## 为什么不用嵌入式 `EmbeddedPhotoPicker`
                 *
                 * Android 16 新增的嵌入式版本签名是
                 * `openSession(IBinder, w, h, gravity, info, executor, client)` ——
                 * 第一参数是调用方自己管理的 SurfaceControl，要自己算尺寸、
                 * 自己画那块区域。适用于"把相册内嵌进聊天输入区"这种场景，
                 * 而我们只是要完成一次附件选择，**内嵌没有任何收益**，
                 * 却要背上 SurfaceControl 的生命周期管理。
                 *
                 * 系统 Photo Picker（独立界面）同样满足核心诉求：
                 *   · 不需要任何存储权限
                 *   · 界面是系统统一的高效网格
                 *   · 支持云端搜索
                 *
                 * 用 `isImageOnlyRequest()` 判断：只有纯图片才切，
                 * 混合类型（`image/` 通配 + `.pdf`）仍然交给原生的文件选择器 ——
                 * Photo Picker 只能选图片，会把用户想选的 PDF 挡掉。
                 */
                return try {
                    if (Build.VERSION.SDK_INT >= 33 && isImageOnlyRequest(params)) {
                        val pick = Intent(MediaStore.ACTION_PICK_IMAGES).apply {
                            type = "image/*"
                            if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                                putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, 10)
                            }
                        }
                        askFile.launch(pick)
                    } else {
                        askFile.launch(params.createIntent())
                    }
                    true
                } catch (e: Exception) {
                    /**
                     * Photo Picker 不可用（极简 ROM / 被禁用）时退回原生选择器，
                     * 而不是直接失败 —— 否则用户的"选图片"按钮会彻底没反应。
                     */
                    try {
                        askFile.launch(params.createIntent())
                        true
                    } catch (e2: Exception) {
                        pendingFilePick = null
                        callback.onReceiveValue(null)
                        false
                    }
                }
            }

            /**
             * ③ 新窗口（`window.open` / `target=_blank`）。
             *
             * 不处理的话，网页里所有"在新标签打开"都是**静默无反应**。
             * 我们的策略最简单也最不容易出错：拦下来，用系统浏览器打开。
             * 不做多 WebView 窗口 —— 这个 App 里没有需要并排看的两个页面。
             */
            override fun onCreateWindow(
                view: WebView,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: android.os.Message,
            ): Boolean {
                val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
                val helper = WebView(this@MainActivity)
                helper.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(v: WebView, req: WebResourceRequest): Boolean {
                        openExternal(req.url.toString(), req.url.scheme)
                        helper.destroy()
                        return true
                    }
                }
                transport.webView = helper
                resultMsg.sendToTarget()
                return true
            }

            /** 定位的**第二重**授权：系统权限之外，WebView 还要问一次 */
            override fun onGeolocationPermissionsShowPrompt(
                origin: String?,
                callback: GeolocationPermissions.Callback?,
            ) {
                val host = origin?.let { Uri.parse(it).host }
                if (callback == null) return
                if (host == null || IN_APP_HOSTS.none { host == it || host.endsWith(".$it") }) {
                    // 第三方页面一律拒：定位只能用于站内
                    callback.invoke(origin, false, false)
                    return
                }
                val fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                val coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                if (fine == PackageManager.PERMISSION_GRANTED || coarse == PackageManager.PERMISSION_GRANTED) {
                    callback.invoke(origin, true, true)
                } else {
                    geoCallback = callback
                    geoOrigin = origin
                    askLocation.launch(
                        arrayOf(
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION,
                        ),
                    )
                }
            }
        }

        /**
         * ④ 下载。
         *
         * `DownloadListener` 只接管**真实网络请求**触发的下载。
         * 网页里 `blob:` + `<a download>` 不产生请求，收不到任何回调 ——
         * 所以后端给了直链（`/files/download-url`、`export.xlsx?as=url`），
         * 这里收到的是真正的 http(s) 链接。
         */
        webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (!isTrustedPage()) return@setDownloadListener
            enqueueDownload(url, userAgent, contentDisposition, mimeType)
        }
    }

    /* ------------------------------------------------------------------ 下载 */

    private fun enqueueDownload(
        url: String,
        userAgent: String?,
        contentDisposition: String?,
        mimeType: String?,
    ) {
        try {
            val name = guessFileName(url, contentDisposition, mimeType)
            val request = DownloadManager.Request(Uri.parse(url)).apply {
                setTitle(name)
                setDescription(getString(R.string.downloading))
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                // 落到系统「下载」目录 —— 用户能在文件管理器里找到
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
                if (!userAgent.isNullOrBlank()) addRequestHeader("User-Agent", userAgent)
                // Cookie 由系统下载器自己从 WebView 同步（本站在 App 里走 Bearer，不依赖它）
                setMimeType(mimeType)
            }
            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            dm.enqueue(request)
            Toast.makeText(this, getString(R.string.download_started, name), Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(this, R.string.download_failed, Toast.LENGTH_LONG).show()
        }
    }

    /** 从 URL / Content-Disposition 猜文件名，并去掉路径分隔符（防目录穿越） */
    private fun guessFileName(url: String, disposition: String?, mime: String?): String {
        val fromHeader = disposition?.let { raw ->
            Regex("filename\\*=UTF-8''([^;]+)").find(raw)?.groupValues?.get(1)?.let {
                try {
                    java.net.URLDecoder.decode(it, "UTF-8")
                } catch (e: Exception) {
                    null
                }
            } ?: Regex("filename=\"([^\"]+)\"").find(raw)?.groupValues?.get(1)
        }
        val fallback = url.substringAfterLast('/').substringBefore('?').ifBlank { "classplus-download" }
        val ext = when {
            mime?.contains("spreadsheet") == true -> ".xlsx"
            mime?.startsWith("image/") == true -> ""
            else -> ""
        }
        val raw = fromHeader ?: (fallback + ext)
        // 只留安全字符：`/` `\` `..` 都可能被系统下载器拼成别的路径
        return raw.replace('/', '_').replace('\\', '_').replace("..", "_").take(120)
    }

    /* ------------------------------------------------------------- 外链 / 设置 */

    /**
     * 用系统打开非 http(s) 链接或站外链接。
     * 壳内不做 `bridge.openExternal` 之外的兜底 —— 网页如果调了桥就由桥处理，
     * 这里只接 WebView 自己拦下来的。
     */
    private fun openExternal(url: String, scheme: String?): Boolean {
        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
            true
        } catch (e: Exception) {
            Toast.makeText(this, getString(R.string.no_app_for_link, scheme ?: url), Toast.LENGTH_LONG).show()
            true
        }
    }

    /* ------------------------------------------------------------------ 权限 */


    /* ------------------------------------------------------------------ 返回键 */

    /**
     * 返回键：先问网页（关弹窗 / 抽屉），没消费才退页面；页面退无可退再按两次退出。
     *
     * 顺序不能反 —— 反了的话弹窗开着时按返回会**直接退页面**，
     * 用户填了一半的表单全丢。
     */
    /**
     * 返回键（Android 13+ 走 [OnBackInvokedDispatcher]；更早走 onKeyDown）。
     *
     * ## 为什么不能两套并存
     *
     * 注册了 `OnBackInvokedCallback` 之后，系统**不再把 BACK 事件下发到
     * `onKeyDown`** —— 但某些 ROM 的兼容层仍可能双发。若两处都调
     * `handleBack()`，一次手势会退两页（用户看到的是"跳过了中间那页"）。
     *
     * 所以用一个显式开关分流：注册成功就置 `usingBackDispatcher = true`，
     * `onKeyDown` 里看到它就直接交给 `super`，绝不重复处理。
     */
    private var usingBackDispatcher = false

    /**
     * 预测性返回回调（Android 13+）。
     *
     * 注册在 `PRIORITY_DEFAULT`，让系统能在手势进行中画出
     * "这一下会退到哪"的预览动画。回调返回后才真正执行返回逻辑。
     */
    private val backCallback: OnBackInvokedCallback? =
        if (Build.VERSION.SDK_INT >= 33) {
            OnBackInvokedCallback { handleBack() }
        } else {
            null
        }

    private fun setupBackDispatcher() {
        if (Build.VERSION.SDK_INT < 33) return
        val dispatcher = onBackInvokedDispatcher
        val cb = backCallback ?: return
        try {
            dispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                cb,
            )
            usingBackDispatcher = true
        } catch (e: Exception) {
            // 注册失败（极少见）→ 退回 onKeyDown 那套，保证返回键仍然可用
            usingBackDispatcher = false
            WorkerLog.add(this, "back: 注册预测性返回失败 ${e.message}")
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(updateCheckRunnable)
        if (::webView.isInitialized) {
            try {
                // 断开 JS 桥并销毁 WebView，避免 Activity 销毁后 WebView 仍持有页面/定时器
                webView.removeJavascriptInterface("ClassPlusNative")
                webView.stopLoading()
                webView.destroy()
            } catch (_: Exception) {
                // 已经随窗口销毁
            }
        }
        if (usingBackDispatcher && Build.VERSION.SDK_INT >= 33) {
            try {
                backCallback?.let { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
            } catch (e: Exception) {
                // 已经随 Activity 销毁
            }
        }
        super.onDestroy()
    }

    @Deprecated("Android 13+ 用 OnBackInvokedCallback；此处仅覆盖低版本与注册失败的情况")
    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && event?.action == KeyEvent.ACTION_DOWN) {
            /**
             * 已经交给 OnBackInvokedDispatcher 了，这里必须让给 super ——
             * 否则同一次返回会被处理两遍。
             */
            if (usingBackDispatcher) return super.onKeyDown(keyCode, event)
            handleBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun handleBack() {
        // ① 网页先消费（同步返回 boolean）
        val consumed = try {
            webView.evaluateJavascript(
                "(function(){try{return typeof window.__cpBack==='function'&&window.__cpBack()===true}catch(e){return false}})()",
            ) { value ->
                if (value != "true") fallbackBack()
            }
            true
        } catch (e: Exception) {
            false
        }
        if (!consumed) fallbackBack()
    }

    /** 网页没消费时的兜底：能后退就后退，否则双击退出 */
    private fun fallbackBack() {
        runOnUiThread {
            if (webView.canGoBack()) {
                webView.goBack()
                return@runOnUiThread
            }
            val now = System.currentTimeMillis()
            if (now - lastBackAt < BACK_TWICE_MS) {
                finish()
            } else {
                lastBackAt = now
                Toast.makeText(this, R.string.back_again_to_exit, Toast.LENGTH_SHORT).show()
            }
        }
    }

    /* ------------------------------------------------------- 文件选择（桥调用） */

    /**
     * 由 `JsBridge.pickFile` 调起系统文件选择器。
     *
     * `accept` 是网页 `<input accept>` 的原样字符串，比如图片通配、
     * `.pdf,.docx`、或 `image/png,image/jpeg`。
     * 这里把它翻成 `EXTRA_MIME_TYPES` —— 只给全通配会让系统选择器
     * 把音乐、字体全放进来，用户挑到一半发现选错了。
     *
     * 注意：这段注释**刻意不写那两个字面量**。Kotlin 的块注释支持嵌套，
     * 注释里出现斜杠加星号会被当成新注释开头，而星号加斜杠会提前闭合，
     * 两者必须成对出现才不会错乱 —— 与其依赖这种微妙的平衡，不如绕开。
     */
    fun launchFilePicker(reqId: String, accept: String, multiple: Boolean) {
        val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
            val mimes = accept.split(',').map { it.trim() }.filter { it.contains('/') }
            if (mimes.isNotEmpty()) putExtra(Intent.EXTRA_MIME_TYPES, mimes.toTypedArray())
        }
        cancelPendingFilePick()
        pendingFilePick = PendingFilePick.ForBridge(reqId)
        try {
            askFile.launch(Intent.createChooser(intent, getString(R.string.pick_file)))
        } catch (e: Exception) {
            pendingFilePick = null
            emitPicked(reqId, null)
        }
    }

    /**
     * 把选中的 URI 回给网页。`uris` 为 null 表示取消。
     *
     * `names` 之前一直传 null，网页收到的是空数组 —— 而
     * `caps/file.ts` 会用它显示"已选择 xxx.pdf"。这里补上真实文件名：
     *
     * 从 `content://` 拿名字只有一条正路：查 `OpenableColumns.DISPLAY_NAME`。
     * 查不到就退回 URI 最后一段（不理想但比空字符串好）。
     */
    private fun emitPicked(reqId: String, uris: List<Uri>?) {
        val payload = org.json.JSONObject().put("reqId", reqId)
        if (uris == null) {
            emitEvent("filePicked", payload.put("uris", org.json.JSONArray()))
            return
        }

        val uriArr = org.json.JSONArray()
        val nameArr = org.json.JSONArray()
        uris.forEach { uri ->
            uriArr.put(uri.toString())
            nameArr.put(displayNameOf(uri))
        }
        emitEvent("filePicked", payload.put("uris", uriArr).put("names", nameArr))

    }

    /** 取 `content://` 的显示名（`OpenableColumns.DISPLAY_NAME`） */
    private fun displayNameOf(uri: Uri): String {
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { c ->
                    val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0 && c.moveToFirst()) {
                        val name = c.getString(idx)
                        if (!name.isNullOrBlank()) return name
                    }
                }
        } catch (e: Exception) {
            // 少数 provider 不支持查询，退回路径尾段
        }
        return uri.lastPathSegment?.substringAfterLast('/') ?: "未命名文件"
    }

    private fun emitEvent(event: String, payload: org.json.JSONObject) {
        runOnUiThread {
            val js = "(function(){try{var h=window.__cpNative&&window.__cpNative.$event;" +
                "if(typeof h==='function')h($payload);}catch(e){}})()"
            webView.evaluateJavascript(js, null)
        }
    }

    /* ------------------------------------------------------------- 深链（通知/小组件） */

    /**
     * 通知被点击、但 App 已经在运行时走这里。
     *
     * `launchMode="singleTask"` 下系统**不会**新建 Activity，而是复用现有的、
     * 调 `onNewIntent()`。不重写这个方法，intent 里的 `open_path` 就被丢掉了 ——
     * 表现是"App 在后台时点通知，只是切回来，还停在原来的页面"。
     *
     * 以前只在 `onCreate` 里读 intent，所以只有"App 完全没启动"时深链才生效，
     * 概率很低，问题一直没暴露。
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // 必须更新，否则后续 getIntent() 拿到的还是首次启动那个
        setIntent(intent)
        markNoticeReadIfNeeded(intent)
        val url = targetUrl(intent)
        if (url == webView.url) return
        runOnUiThread {
            errorPanel.visibility = View.GONE
            webView.loadUrl(url)
        }
    }

    /**
     * 点开通知即已读。
     *
     * ## 为什么放在原生而不是网页
     *
     * "用户点开了通知"这个事实只有原生知道（`PendingIntent` 才带 id）。
     * 网页只能看到"用户进了 /notices"，分不清是主动点进来还是从通知进来的。
     *
     * ## 为什么标到这一条为止
     *
     * 用户点的是最新那条，但列表里它前面还有若干条未读 ——
     * 实际上他点进来就会往下扫，逐条标已读既啰嗦又不符合真实阅读行为。
     * 所以一次 `upToId = <点开的这条>` 全标掉。
     *
     * ## 失败不打扰用户
     *
     * 后台线程里跑，失败只记 WorkerLog。已读状态是"锦上添花"，
     * 不能因为它失败就阻塞页面打开。
     */
    /**
     * 点开通知即已读。
     *
     * ## 为什么必须校验调用来源（2026-12-09 安全审查 M-9）
     *
     * `MainActivity` 是 `exported="true"` 的 LAUNCHER Activity。任何装了
     * App 的设备（**不需要任何权限**）都能这样拉起它：
     *
     * ```
     * startActivity(Intent().setComponent(
     *     cn.lizishuo.classplus/.MainActivity).putExtra("notice_id", 999999L))
     * ```
     *
     * 于是 App 用**用户自己的 token** 把 `id ≤ 999999` 的通知全标已读。
     * 用户错过调课/签到通知，且界面上没有任何提示。
     *
     * ## 判据
     *
     * 只有**同一进程内**构造的 Intent 才可能是我们自己发的
     * （通知的 `PendingIntent` 由系统以本应用身份投递）。
     * 外部 App 投来的 Intent 一定不满足下面两条之一。
     *
     * 这两条不容易伪造：
     *   · `EXTRA_FROM_SELF` —— 我们在 `NotifyHelper.openApp()` 里写入的私有标记
     *   · `launchSource` —— 外部启动时系统填的是调用方包名，不是我们自己
     */
    private fun isSelfLaunched(intent: Intent?): Boolean {
        if (intent == null) return false
        // ① 必须带我们自己的私有标记
        if (!intent.getBooleanExtra(EXTRA_FROM_SELF, false)) return false
        // ② 启动来源必须是本应用（外部拉起时这里是对方包名）
        val source = if (Build.VERSION.SDK_INT >= 22) {
            referrer?.host ?: ""
        } else {
            ""
        }
        return source.isEmpty() || source == packageName
    }

    private fun markNoticeReadIfNeeded(intent: Intent?) {
        if (!isSelfLaunched(intent)) return
        val noticeId = intent?.getLongExtra(EXTRA_NOTICE_ID, 0L) ?: 0L
        if (noticeId <= 0L) return
        // 同一条通知被反复点（App 已在栈里）时不要重复请求
        if (lastMarkedNoticeId == noticeId) return
        /**
         * 只认本应用真正展示过的那条通知 id（消费一次即失效）。
         * `EXTRA_FROM_SELF` / referrer 判定可被外部 App 伪造，这里再加一道
         * 无法凭 Intent 猜中的凭据，防止任意 noticeId 被标记已读。
         */
        if (!NotifyHelper.consumeShownNoticeId(this, noticeId)) {
            intent?.removeExtra(EXTRA_NOTICE_ID)
            return
        }
        lastMarkedNoticeId = noticeId

        // 消费掉，避免下次 onNewIntent 复用同一个 intent 时误判
        intent?.removeExtra(EXTRA_NOTICE_ID)

        // 注意：Thread lambda 里的 `this` 是 Thread 实例，必须用 outer 限定
        val host = this
        Thread {
            try {
                val body = org.json.JSONObject().put("upToId", noticeId.toString())
                val res = kotlinx.coroutines.runBlocking {
                    ApiClient.postJson(host, "/api/notices/mark-read", body)
                }
                WorkerLog.add(
                    host,
                    if (res != null) "已读: 通知到 $noticeId 已标记" else "已读: 标记失败（稍后网页会补）",
                )
            } catch (e: Exception) {
                WorkerLog.add(host, "已读: 异常 ${e.message}")
            }
        }.start()
    }

    /** 最近一次已标记的通知 id，避免重复请求 */
    @Volatile
    private var lastMarkedNoticeId = 0L

    /**
     * 这个文件请求是不是"只要图片"。
     *
     * `FileChooserParams` 没有现成的 `isImageOnly()`（实测 android.jar 里
     * 只有 `getAcceptTypes()` / `getMode()`），得自己从 accept 列表判断。
     *
     * 判断规则：
     *   · 空数组 → 视为不限定，**不**走 Photo Picker（用户可能要选任意文件）
     *   · 全部是 image 通配或 `image/xxx` 或常见图片扩展名 → 是
     *   · 只要混进一个非图片（如 `.pdf`）→ 不是，交给原生选择器
     *
     * 这条判断很关键：混合类型若误走 Photo Picker，用户想选的 PDF
     * 会**直接看不到**，还以为文件丢了。
     */
    private fun isImageOnlyRequest(params: WebChromeClient.FileChooserParams): Boolean {
        val types = try {
            params.acceptTypes?.filter { it.isNotBlank() } ?: emptyList()
        } catch (e: Exception) {
            emptyList()
        }
        if (types.isEmpty()) return false

        val imageExt = setOf(".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic", ".heif")
        return types.all { raw ->
            val t = raw.trim().lowercase()
            t == "image/*" || t.startsWith("image/") || imageExt.any { t.endsWith(it) }
        }
    }

    /**
     * 从 intent 推导要打开的页面。
     *
     * ## 安全：只接受「站内相对路径」
     *
     * `open_path` 来自 `PendingIntent`，理论上只有我们自己能构造。
     * 但如果哪天多了一个 exported 的 receiver 或 App Links，
     * 外部就能塞进来任意字符串。所以这里严格校验：
     *
     *   · 必须以**单个** `/` 开头 —— 挡掉 `//evil.com`
     *     （协议相对 URL，会被 WebView 当外部域名加载）
     *   · 不能含协议前缀（`http:` / `javascript:` / `file:` …）
     *   · 去掉空格与控制字符
     *
     * 任何一条不满足就回首页，不做"尽力兼容"——这里宁可按最严处理。
     */
    private fun targetUrl(from: Intent?): String {
        /*
          三个来源，优先级从高到低：

            1. 深链 Uri（`classplus://open?path=/signup` 或 `https://…/app/signup`）
            2. 通知携带的 `open_path` extra
            3. 都没有 → 首页

          深链排在 extra 前面，因为「用户明确点了某个链接」比「通知里附带的默认落点」
          更能代表意图。
        */
        val deepPath = pathFromDeepLink(from?.data)
        val raw = deepPath ?: from?.getStringExtra(EXTRA_OPEN_PATH)?.trim().orEmpty()
        if (raw.isEmpty()) return BASE_URL

        val safe = raw.filter { it.code in 0x21..0x7E || it.code > 0x7F }.trim()
        val looksRelative = safe.startsWith("/") &&
            !safe.startsWith("//") &&
            !safe.contains("://")
        if (!looksRelative) {
            return BASE_URL
        }
        return BASE_URL.trimEnd('/') + safe
    }

    /**
     * 从深链 Uri 里取出相对路径。
     *
     * 支持两种形式，与 `AndroidManifest.xml` 的两个 intent-filter 一一对应：
     *
     * ```
     * classplus://open?path=/signup          →  /signup
     * https://classplus.example.com/app/signup  →  /signup
     * ```
     *
     * ## 为什么这里要自己拼路径，而不是直接用 uri.path
     *
     * `https://…/app/signup` 的 `uri.path` 是 `/app/signup` ——
     * 直接拿去加载会 404，因为网页里没有 `/app` 这个路由。
     * 所以要把 `/app` 前缀剥掉，还原成站内真实路由。
     *
     * ## 安全
     *
     * 只接受**站内相对路径**：必须 `/` 开头、不能是 `//`（协议相对 URL）、
     * 不能带 `://`。否则外部可以用 `classplus://open?path=https://evil.com`
     * 把壳当成任意网页的浏览器 —— 那是真的能被钓鱼利用的洞。
     */
    private fun pathFromDeepLink(uri: Uri?): String? {
        if (uri == null) return null
        return when {
            uri.scheme == "classplus" -> {
                val raw = uri.getQueryParameter("path")?.trim().orEmpty()
                raw.ifBlank { null }
            }
            uri.scheme == "https" && IN_APP_HOSTS.contains(uri.host.orEmpty()) -> {
                val full = uri.path.orEmpty()
                val inner = full.removePrefix("/app")
                if (inner.isEmpty()) "/" else inner
            }
            else -> null
        }
    }

    /* ------------------------------------------------------------- 安全区 / 前台 */

    /**
     * 系统栏样式。
     *
     * ## 为什么颜色必须透明
     *
     * 之前状态栏用的是 `colorPrimaryDark`（深蓝），而页面顶栏是 `bg-surface`
     * （浅灰白）。于是在真机上看到"上面一条深蓝、下面一片白"，观感割裂。
     *
     * 透明之后，状态栏区域显示的是**网页自己的背景色** ——
     * 浅色模式下是浅灰白、暗色模式下是深灰，天然统一，不需要壳再猜颜色。
     *
     * ## 图标明暗必须跟着系统走
     *
     * 透明状态栏下，图标颜色不能写死：
     *   · 浅色页面 → 需要深色图标（isAppearanceLightStatusBars = true）
     *   · 暗色页面 → 需要浅色图标（false）
     * 写死任何一个，另一半场景下就看不见图标。
     */
    private fun applySystemBars() {
        /**
         * 用**页面主题**而不是系统主题决定图标明暗。
         *
         * `pageDark` 由网页通过桥的 `setColorScheme` 告知，并持久化 ——
         * 冷启动那一瞬还没拿到网页的值，就用上次记住的，
         * 避免"先亮后暗"跳一下。
         */
        val dark = pageDark ?: lastKnownPageDark() ?: isSystemDark()

        /**
         * 关掉系统给透明系统栏加的半透明遮罩（对比度强制）。
         *
         * 只对 **API 29–34** 需要手动关：从 API 35（Android 15）起这两个
         * 属性被废弃，系统在 edge-to-edge 下不再叠加遮罩，再调只是空操作。
         * 所以这里加版本上界，而不是留一条对着新系统刷 deprecation 的代码。
         */
        if (Build.VERSION.SDK_INT in 29..34) {
            @Suppress("DEPRECATION")
            window.isStatusBarContrastEnforced = false
            @Suppress("DEPRECATION")
            window.isNavigationBarContrastEnforced = false
        }
        @Suppress("DEPRECATION")
        run {
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
        }

        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark

        // WebView 自身背景透明，否则暗色模式下会先闪一下白底
        if (::webView.isInitialized) webView.setBackgroundColor(Color.TRANSPARENT)
    }

    /** 网页当前主题（null = 还没收到网页的通知） */
    @Volatile
    private var pageDark: Boolean? = null

    /**
     * 网页调用桥的 `setColorScheme` 时进入。
     *
     * 只改状态栏/导航栏图标明暗，不动网页内容 —— 主题本身是网页自己管的。
     */
    fun applyColorSchemeFromPage(dark: Boolean) {
        pageDark = dark
        getSharedPreferences("cp_app", MODE_PRIVATE).edit()
            .putBoolean("last_page_dark", dark).apply()
        runOnUiThread { applySystemBars() }
    }

    private fun lastKnownPageDark(): Boolean? {
        val prefs = getSharedPreferences("cp_app", MODE_PRIVATE)
        // 没存过就返回 null（交给系统判断），不要默认 false ——
        // 默认 false 会让暗色用户在冷启动时先看到一帧深色图标
        if (!prefs.contains("last_page_dark")) return null
        return prefs.getBoolean("last_page_dark", false)
    }

    /** 系统当前是否处于暗色模式 */
    private fun isSystemDark(): Boolean {
        val mode = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return mode == Configuration.UI_MODE_NIGHT_YES
    }

    /**
     * 系统切暗色/亮色。
     *
     * manifest 里声明了 `configChanges="uiMode"`（避免切换主题时整页重建、
     * 把用户填了一半的表单丢掉），所以这里必须自己把系统栏重新刷一遍。
     */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applySystemBars()
        // 通知网页重算一次安全区（旋转、导航模式切换后 inset 会变）
        if (::webView.isInitialized) {
            webView.evaluateJavascript(
                "(function(){try{window.dispatchEvent(new Event('cp:insets'))}catch(e){}})()",
                null,
            )
        }
    }

    /**
     * 安全区。
     *
     * `targetSdk 34` + edge-to-edge 下，`env(safe-area-inset-*)` 在
     * WebView 里**不可靠**（Android 上经常是 0）。所以壳自己量出来，
     * 通过桥的 `getSafeAreaInsets()` 交给网页。
     *
     * ⚠️ 必须挂在 root View 上：`onApplyWindowInsets` 是 **View** 的方法，
     * Activity 没有这个可 override 的签名（写了会报 "overrides nothing"）。
     */
    private fun installInsetsListener() {
        val root = findViewById<View>(R.id.root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            /**
             * 只取 `systemBars()`，**不能**把 `ime()` 并进来。
             *
             * 之前写成 `systemBars() or ime()`，键盘一弹出 bottom 就变成键盘高度
             * （300px 上下），网页据此把 `--cp-safe-bottom` 设成 300px ——
             * 底栏会直接跳起来悬在半空。
             *
             * 键盘高度网页自己是能从 `visualViewport` 拿到的（见 layout.ts 的
             * `keyboardInset`），不需要壳再喂一遍，更不能混进安全区。
             */
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            (webView.getTag(R.id.tag_bridge) as? JsBridge)?.updateInsets(bars.top, bars.bottom)

            /**
             * 键盘：把 IME 高度做成 root 的底部内边距。
             *
             * 为什么必须自己处理：开了 edge-to-edge 之后，
             * `windowSoftInputMode="adjustResize"` **不再自动生效** ——
             * 系统认为窗口已经铺满全屏，没什么可 resize 的。
             * 结果是键盘弹起来直接盖住输入框。
             *
             * 这里手动把 WebView 的高度压下去，效果与 adjustResize 完全一致：
             * 网页里的 `fixed bottom-0` 底栏也会跟着上移，正好落在键盘上方。
             *
             * 不用 `--cp-keyboard` 那条路：那是靠 `visualViewport` 算的，
             * 而 WebView 被压高之后 visualViewport 也就等于视口，算出来恒为 0。
             */
            view.setPadding(0, 0, 0, ime.bottom)

            // ViewCompat 的回调参数与返回值都是 WindowInsetsCompat，
            // 不要转成平台的 WindowInsets（会类型不匹配）
            insets
        }
    }

    override fun onResume() {
        super.onResume()
        AppState.setForeground(true)

        /**
         * 回到前台时把常驻服务拉起来。
         *
         * ## 为什么必须在这里（2026-12-09 修）
         *
         * `RealtimeService.start()` 之前**只被两处调用**：
         *   1. `BootReceiver` —— 已改为只排 WorkManager
         *   2. 用户手动拨设置页的"实时通道"开关
         *
         * 也就是说：**正常打开 App 从来不会启动它**。加上 `isEnabled`
         * 默认 false，这个服务在绝大多数人的手机上从未运行过 ——
         * 于是没有长连接、没有 5 分钟轮询、没有到场采集，
         * 通知只能靠 WorkManager 的 15 分钟兜底，表现就是"没有通知"。
         *
         * 选在 `onResume` 是因为：这是 Android 允许启动前台服务的时机
         * （从纯后台启动在 12+ 会被 `ForegroundServiceStartNotAllowedException` 拒绝），
         * 而用户此刻正看着 App，起一条常驻通知也不突兀。
         */
        if (RealtimeService.isEnabled(this) && TokenStore.hasSession()) {
            RealtimeService.start(this)
        }

        // 回到前台：立刻补一次轮询（用户最可能在这时候等通知）
        PollWorker.runOnceNow(this)

        /**
         * 桌面小组件也顺手刷一次（用户刚看过 App，数据最可能已变）。
         *
         * 用后台线程而不是协程：`MainActivity` 没有自己的 CoroutineScope，
         * 而 `onResume` 里也不该 `runBlocking`（会卡住首帧）。
         * 刷小组件是"锦上添花"，失败不影响任何交互。
         */
        if (RealtimeService.isEnabled(this) && TokenStore.hasSession()) {
            val appCtx = applicationContext
            AppScope.io.launch {
                try {
                    WidgetData.refresh(appCtx)
                } catch (e: Exception) {
                    WorkerLog.add(appCtx, "widget: onResume 刷新失败 ${e.message}")
                }
            }
        }
    }

    override fun onPause() {
        AppState.setForeground(false)
        super.onPause()
    }

    /* -------------------------------------------------------------- 信任判定 */

    fun isTrustedPage(): Boolean {
        val host = currentPageHost ?: return false
        val scheme = currentPageScheme
        if (scheme != null && scheme != "https") return false
        return isTrustedHost(host)
    }

    private fun isTrustedHost(host: String): Boolean =
        IN_APP_HOSTS.any { host == it || host.endsWith(".$it") }

    private fun isSsoHost(host: String): Boolean =
        SSO_NAV_HOSTS.any { host == it || host.endsWith(".$it") }

    /**
     * 给桥/下载器用的 WebView 引用（它们要能在 UI 线程跑 JS）。
     *
     * 名字**不能**叫 `webView()` —— 会与同名的 `lateinit var webView` 冲突，
     * 编译报 "Overload resolution ambiguity"（属性与无参函数同名时
     * `webView.xxx` 无法判定）。
     */
    fun hostWebView(): WebView = webView

    /** 供桥主动刷新页面（清缓存后） */
    fun reloadHome() {
        runOnUiThread { webView.loadUrl(BASE_URL) }
    }
}
