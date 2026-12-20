package cn.lizishuo.classplus

import android.app.Activity
import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.webkit.WebView
import androidx.core.view.WindowCompat

/**
 * 系统栏（状态栏/导航栏）透明与图标明暗适配工具。
 *
 * 由页面主题（`setColorScheme` 持久化结果）优先驱动，冷启动未收到网页回传时
 * 回退到上次记忆值或系统暗色模式，避免启动闪烁。
 */
internal object SystemBarsHelper {
    private const val PREFS_NAME = "cp_app"
    private const val KEY_LAST_PAGE_DARK = "last_page_dark"

    fun lastKnownPageDark(context: Context): Boolean? {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.contains(KEY_LAST_PAGE_DARK)) return null
        return prefs.getBoolean(KEY_LAST_PAGE_DARK, false)
    }

    fun savePageDark(context: Context, dark: Boolean) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_LAST_PAGE_DARK, dark)
            .apply()
    }

    fun isSystemDark(context: Context): Boolean {
        val mode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return mode == Configuration.UI_MODE_NIGHT_YES
    }

    fun apply(activity: Activity, pageDark: Boolean?, webView: WebView?) {
        val dark = pageDark ?: lastKnownPageDark(activity) ?: isSystemDark(activity)
        val window = activity.window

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

        webView?.setBackgroundColor(Color.TRANSPARENT)
    }
}
