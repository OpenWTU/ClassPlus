package cn.lizishuo.classplus

import android.content.Context
import android.content.SharedPreferences

/**
 * 进程级的「App 是否在前台」状态。
 *
 * 为什么不用 Activity 的 onResume/onPause：轮询几乎全在
 * WorkManager 里跑（没有 Activity），它需要知道"用户正看着屏幕吗"
 * 来决定要不要弹通知 —— 前台时不弹（页面自己会显示未读红点），
 * 后台才弹。
 *
 * `@Volatile` 是必须的：写发生在 UI 线程，读发生在 WorkManager 线程。
 */
object AppState {
    @Volatile
    var foreground: Boolean = false
        private set

    /** 实时通道（前台服务）当前是否真的连着 WS */
    @Volatile
    var wsConnected: Boolean = false

    private lateinit var prefs: SharedPreferences

    fun init(context: Context) {
        prefs = context.applicationContext.getSharedPreferences("cp_app", Context.MODE_PRIVATE)
    }

    fun setForeground(value: Boolean) {
        foreground = value
        if (value) prefs.edit().putLong("last_foreground_at", System.currentTimeMillis()).apply()
    }

    /** 用户最近一次把 App 放到前台的时间（排障用） */
    fun lastForegroundAt(): Long = prefs.getLong("last_foreground_at", 0L)
}
