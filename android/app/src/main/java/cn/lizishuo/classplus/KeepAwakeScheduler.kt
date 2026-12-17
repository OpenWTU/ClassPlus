package cn.lizishuo.classplus

import android.content.Context

/**
 * 保活状态查询。
 *
 * 真正让进程活着的三件事，各自独立：
 *   1. 前台服务（`PresenceForegroundService`）—— 主手段
 *   2. 电池优化白名单 —— 用户授权后系统不再"空闲时冻结"
 *   3. 厂商自启白名单 —— 开机/被清后台后能自己回来
 *
 * 这里只做**如实汇报**，不偷偷摸摸搞对抗（那些手段在 Android 14 上
 * 大多已经失效，或者会被判定为恶意行为）。
 * 网页设置页拿到真实状态后才好给用户看"还差哪一步"。
 */
object KeepAwakeScheduler {

    fun isActive(context: Context): Boolean {
        val pm = context.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    /** 是否已经在前台服务里（用于设置页显示"后台运行中"） */
    fun serviceRunning(context: Context): Boolean = PresenceCollector.isRunning()

    /** 三件事的完成情况，给设置页一张清单 */
    fun report(context: Context): org.json.JSONObject = org.json.JSONObject().apply {
        put("batteryUnrestricted", isActive(context))
        put("notificationsGranted", NotifyHelper.canNotify(context))
        put("hasSession", TokenStore.hasSession())
        put("presenceRunning", PresenceCollector.isRunning())
        put("accessibilityEnabled", KeepAliveAccessibilityService.isEnabled(context))
        put("exactAlarmGranted", CheckinAlarm.canScheduleExact(context))
    }
}
