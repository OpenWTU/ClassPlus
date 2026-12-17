package cn.lizishuo.classplus

import android.content.Context
import android.content.Intent

/**
 * 后台常驻的**开关门面**。
 *
 * 真正的服务是 `PresenceForegroundService` —— 这里只是给桥和 Activity
 * 一个稳定的入口，避免调用方关心"到底起了几个服务"。
 *
 * ## 为什么只起一个前台服务
 *
 * 采集到场证据和收实时通知都需要常驻。分成两个服务会在通知栏
 * 留两条"正在运行"，用户第一反应是关掉其中一条，
 * 结果关错的那条正好是采集 —— 数据没了还查不出来。
 */
object RealtimeService {

    private const val PREFS = "cp_app"
    private const val KEY_ENABLED = "realtime_enabled"

    /**
     * 实时通道是否启用。
     *
     * **默认 true**（原来是 false）。
     *
     * 默认 false 的后果比想象中严重：这是"后台收通知"的主通道，
     * 而它的开启入口只在设置页的一个开关上。绝大多数用户不会去点，
     * 于是 App 从来没有实时通道，通知延迟 15 分钟起步 ——
     * 表现就是"没有通知"。
     *
     * 现在默认开启；用户显式关掉才记 false。
     */
    fun isEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ENABLED, true)

    fun setEnabled(context: Context, on: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean(KEY_ENABLED, on).apply()
    }

    /**
     * 启动常驻服务。
     *
     * ## 启动时机
     *
     * 由 `MainActivity.onResume` 调用 —— 那时用户正看着 App，
     * 属于系统允许启动前台服务的时机（从纯后台启动在 Android 12+ 会被拒）。
     *
     * 服务内部会按已授予的权限选类型（`resolveServiceType`），
     * 所以**不需要**在这里预判定位权限：没定位就用 `specialUse` 跑轮询与长连接。
     */
    /** 开机广播触发时带上：Android 14+ 禁止后台启动 location 类型 FGS，服务凭此选非定位类型 */
    const val EXTRA_FROM_BOOT = "cp.from_boot"

    fun start(context: Context, fromBoot: Boolean = false) {
        try {
            val intent = Intent(context, PresenceForegroundService::class.java)
            if (fromBoot) intent.putExtra(EXTRA_FROM_BOOT, true)
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        } catch (e: Exception) {
            // Android 12+ 从后台调 startForegroundService 会抛
            // ForegroundServiceStartNotAllowedException —— 记一笔，
            // 下次进前台时 MainActivity 会再试一次
            WorkerLog.add(context, "service: 启动失败 ${e.message}")
        }
    }



    fun stop(context: Context) {
        try {
            context.stopService(Intent(context, PresenceForegroundService::class.java))
        } catch (e: Exception) {
            // 已经停了
        }
    }
}
