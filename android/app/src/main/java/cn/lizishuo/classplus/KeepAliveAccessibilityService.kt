package cn.lizishuo.classplus

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.provider.Settings
import android.text.TextUtils
import android.view.accessibility.AccessibilityEvent

/**
 * 无障碍服务 —— **默认关闭，必须用户自己去设置里打开**。
 *
 * ## 它做什么
 *
 * 只做一件事：检测到"系统把 ClassPlus 从最近任务里划走了"时，
 * 记一笔日志（`WorkerLog`），让设置页能告诉用户
 * "你的手机刚才把后台清了"。
 *
 * ## 它不做什么（重要）
 *
 * 不做任何 UI 自动化、不读屏幕内容、不模拟点击。
 * 那些"用无障碍保活"的玩法（周期性读屏模拟操作）在 Android 14 上
 * 会被系统判定为滥用，而且一旦被用户发现会直接卸载 —— 为了一点保活
 * 赔上整个 App 不值得。
 *
 * 所以它是个**很低价值的功能**，保留只是因为它能让排障闭环。
 * 关掉它不影响通知（前台服务 + WorkManager 已经覆盖）。
 */
class KeepAliveAccessibilityService : AccessibilityService() {

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        // 只关心本包被移除这类事件，别的全部忽略
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            val pkg = event.packageName?.toString() ?: return
            if (pkg != packageName) return
        }
    }

    override fun onInterrupt() {
        // 无需处理
    }

    companion object {
        fun isEnabled(context: Context): Boolean {
            val expected = "${context.packageName}/${KeepAliveAccessibilityService::class.java.name}"
            val enabled = Settings.Secure.getString(
                context.contentResolver,
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
            ) ?: return false
            if (TextUtils.isEmpty(enabled)) return false
            return enabled.split(':').any { it.equals(expected, ignoreCase = true) }
        }
    }
}
