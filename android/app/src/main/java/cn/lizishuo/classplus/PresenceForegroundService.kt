package cn.lizishuo.classplus

import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * 常驻前台服务。
 *
 * ## 它同时干两件事，因为只能有一个常驻通知
 *
 * 1. **到场证据采集**：每 5 分钟问服务端"现在有没有窗口"，有就开始采
 *    （真正采样在 `PresenceCollector`，这层只负责按时问）
 * 2. **实时通知**：保持一条长连接收新通知；断了就退回轮询
 *
 * ## foregroundServiceType 必须写全
 *
 * Android 14 (targetSdk 34) 起，启动前台服务时**声明与实际用途不符**会直接抛
 * `SecurityException`。这里的类型：
 *   · `location`        —— 采集阶段要读定位
 *   · `connectedDevice` —— BLE 扫描属于这一类
 *
 * **刻意不含 `dataSync`**（2026-12-09 查证）：
 *   · Android 15 + targetSdk 35 起，dataSync 服务每 24 小时只能跑 6 小时，
 *     到点必须 stopSelf，否则系统抛异常 —— 我们这个服务是常驻的，加了必被强杀
 *   · BOOT_COMPLETED 广播不允许启动 dataSync 类型的前台服务，开机自启会失效
 *
 * 两个类型都要在 manifest 里声明，否则 build 能过、运行时崩。
 *
 * ## 为什么 5 分钟问一次而不是精确闹钟
 *
 * 精确闹钟（`setExactAndAllowWhileIdle`）在 Android 12+ 需要
 * `SCHEDULE_EXACT_ALARM` 权限，而且厂商会给"频繁精确闹钟"打差评。
 * 5 分钟粒度对我们的场景足够 —— 窗口最长提前量是 1 分钟预热，
 * 早一两分钟开始采完全没有损失。
 */
class PresenceForegroundService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var loop: Job? = null

    /**
     * 实时通知客户端。
     *
     * 收到服务端推送时只做一件事：**立刻触发一次通知轮询**。
     * 不自己拼通知 —— "弹什么、游标怎么走"仍然只有 `NoticePoller` 一处逻辑。
     */
    private var realtime: RealtimeClient? = null

    /**
     * 循环节拍。
     *
     * 之前只有一个 5 分钟的节拍，通知和"窗口检查"共用 ——
     * 意味着**通知最长要等 5 分钟**才弹出来。
     *
     * 现在拆成两档：
     *   · 通知：每 [NOTICE_EVERY] 个节拍 = 60 秒
     *   · 窗口：每 [WINDOW_EVERY] 个节拍 = 5 分钟
     *
     * 为什么不做到秒级：后端**没有 WebSocket**（`/ws` 是 nginx 里
     * 预留的空位，API 侧从未实现），所以实时性只能靠轮询。
     * 60 秒已经够"收到就知道"，再密就是白耗电。
     */
    private val TICK_MS = 60_000L
    private val NOTICE_EVERY = 1
    private val WINDOW_EVERY = 5
    /** 本次启动是否来自 BOOT_COMPLETED（禁用定位类型时也不能偷偷采位置） */
    private var bootOnly = false

    override fun onCreate() {
        super.onCreate()
        AppState.init(this)
        TokenStore.init(this)
        NotifyHelper.ensureChannels(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        /**
         * 前置门槛：`location` 类型的前台服务**要求定位权限已授予**。
         *
         * Android 10 起，`startForeground(..., FOREGROUND_SERVICE_TYPE_LOCATION)`
         * 在没有 `ACCESS_FINE/COARSE_LOCATION` 时会抛 `SecurityException`，
         * 服务直接崩溃 —— 而且它是在 `onStartCommand` 里崩，表现为
         * "App 一打开就闪退"，很难联想到是权限顺序问题。
         *
         * 所以这里先判权限。没有就不起服务，**通知轮询交给 WorkManager**
         * （那条路不需要前台服务，只是实时性差一些）。
         * 这也避免了一条无意义的前台通知常驻。
         */
        // 开机自启标记：只影响本次启动的前台服务类型/定位采集，用户回到 App 再次 start 时会被新 intent 覆盖
        bootOnly = intent?.getBooleanExtra(RealtimeService.EXTRA_FROM_BOOT, false) == true
        if (!startAsForeground(bootOnly)) {
            stopSelf()
            return START_NOT_STICKY
        }

        startRealtime()

        if (loop?.isActive != true) {
            loop = scope.launch { runLoop() }
        }
        // START_STICKY：被系统杀掉后自动重建（不带 intent）
        return START_STICKY
    }

    private fun hasLocationPermission(): Boolean =
        checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED

    /** 蓝牙权限（API 31+ 是运行时权限；31 以下只需要 manifest 声明） */
    private fun hasBluetoothPermission(): Boolean {
        if (Build.VERSION.SDK_INT < 31) return true
        return checkSelfPermission(android.Manifest.permission.BLUETOOTH_SCAN) ==
            PackageManager.PERMISSION_GRANTED
    }

    /**
     * 切到前台。
     *
     * @return false 表示系统拒绝（权限/类型不匹配/后台启动限制），调用方应 stopSelf
     *
     * 只声明 `location | connectedDevice` 两个类型 —— **不加 dataSync**：
     *   · dataSync 在 Android 15 起每 24 小时只能跑 6 小时，到点必须 stopSelf
     *   · BOOT_COMPLETED 不允许启动 dataSync 类型的前台服务
     * 两条都会让这个常驻服务变成"装上去 6 小时后失效"。
     */
    private fun startAsForeground(disableLocation: Boolean = false): Boolean {
        val notification = NotifyHelper.buildServiceNotification(this, describeState())
        return try {
            // 带 type 的重载从 API 29 起可用；更早没有类型概念
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NotifyHelper.ID_SERVICE, notification, resolveServiceType(disableLocation))
            } else {
                startForeground(NotifyHelper.ID_SERVICE, notification)
            }
            true
        } catch (e: Exception) {
            /**
             * 常见原因：
             *   · Android 12+ 从后台启动前台服务被拒
             *     （ForegroundServiceStartNotAllowedException）
             *   · 厂商 ROM 额外限制
             * 不 catch 会直接崩进程 —— 而这个调用发生在开机、轮询回调等多个
             * 不可控时机。
             */
            WorkerLog.add(this, "service: startForeground 被拒 ${e.javaClass.simpleName} ${e.message}")
            false
        }
    }

    /**
     * 按**已授予的权限**选前台服务类型。
     *
     * Android 规定：声明了某类型，调 `startForeground` 时该类型对应的权限
     * 必须已授予，否则抛 `SecurityException`。所以不能写死。
     *
     * | 已授予 | 用什么类型 |
     * |---|---|
     * | 定位 | `location`（+ 蓝牙则再加 `connectedDevice`） |
     * | 只有蓝牙 | `connectedDevice` |
     * | 都没有 | `specialUse` |
     *
     * 最后一档是关键：通知轮询/长连接和定位无关，不该因为没给定位权限
     * 就整个不跑 —— 之前把它当成硬前提，导致服务从来没起来过，
     * 于是通知延迟变成 15 分钟（WorkManager 下限）、实时通道更是完全没有。
     */
    private fun resolveServiceType(disableLocation: Boolean = false): Int {
        var type = 0
        // 开机广播等后台启动场景不能声明 location 类型（Android 14+ while-in-use 限制）
        if (!disableLocation && hasLocationPermission()) {
            type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
        }
        if (hasBluetoothPermission()) {
            type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
        }
        if (type == 0) {
            type = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        }
        return type
    }

    /**
     * 建立实时通道。
     *
     * 令牌由这里提供：连接/重连时实时客户端会回调它拿 access token，
     * 快过期了就现刷一次 —— 避免把"取 token"这件事散落到重连逻辑里。
     */
    private fun startRealtime() {
        if (realtime != null) return
        realtime = RealtimeClient(this) {
            // 收到 notice.published：立刻拉一次，秒级弹通知
            scope.launch {
                NoticePoller.pollOnce(this@PresenceForegroundService)
            }
        }.also { client ->
            client.start { TokenStore.access() }
        }
    }

    private fun describeState(): String =
        if (PresenceCollector.isRunning()) "正在记录到场信息" else "已连接班级通知"

    private suspend fun runLoop() {
        var tick = 0L
        while (scope.isActive) {
            try {
                if (!TokenStore.hasSession()) {
                    // 没有后台会话 → 什么都做不了。等网页登录后调 adoptSession
                    WorkerLog.add(this, "service: 无后台会话，空转")
                } else {
                    // ① 通知：每分钟
                    if (tick % NOTICE_EVERY == 0L) {
                        NoticePoller.pollOnce(this)
                    }
                    /**
                     * ② 签到窗口的常驻强通知：每分钟刷新一次。
                     *
                     * 60 秒是刻意的：倒计时按分钟变化，刷太勤会被系统判定
                     * 高频更新而**失去 Live Update 的晋升资格**，反而更差。
                     */
                    if (tick % NOTICE_EVERY == 0L) {
                        CheckinNotifier.refresh(this)
                        /**
                         * ③ 桌面小组件：与通知同一节拍。
                         *
                         * 小组件自己不能联网（AppWidgetProvider 没有网络上下文），
                         * 数据全靠这里写进本地快照；写完再主动触发一次重绘，
                         * 否则要等系统 `updatePeriodMillis`（最长 30 分钟）才更新。
                         */
                        WidgetData.refresh(this)
                    }
                    // ② 窗口：每 5 分钟（决定要不要开始采集，不需要更密）
                    if (tick % WINDOW_EVERY == 0L && !bootOnly) {
                        PresenceCollector.refreshWindows(this)
                    }
                }
            } catch (e: Exception) {
                WorkerLog.add(this, "service: 循环异常 ${e.message}")
            }
            tick++
            delay(TICK_MS)
        }
    }


    override fun onDestroy() {
        PresenceCollector.stop(this, "服务停止")
        realtime?.stop()
        realtime = null
        loop?.cancel()
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
