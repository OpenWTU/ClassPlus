package cn.lizishuo.classplus

import android.content.Context

/**
 * 后台任务执行日志（环形，最近 60 条）。
 *
 * 为什么要有：通知没弹时，用户只会说"没收到"，
 * 而 WorkManager 的失败原因（网络、电量限制、被厂商杀）在系统里查不到。
 * 这里记一条就能回答"上次轮询是什么时候、结果如何"。
 *
 * 桥方法 `workerLogs()` 把它暴露给网页的设置页。
 */
object WorkerLog {
    private const val MAX = 60
    private const val KEY = "worker_logs"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences("cp_app", Context.MODE_PRIVATE)

    @Synchronized
    fun add(context: Context, message: String) {
        val entry = "${System.currentTimeMillis()}\t$message"
        val current = prefs(context).getString(KEY, "") ?: ""
        val lines = buildList {
            add(entry)
            if (current.isNotBlank()) addAll(current.split("\n"))
        }.take(MAX)
        prefs(context).edit().putString(KEY, lines.joinToString("\n")).apply()
    }

    @Synchronized
    fun dump(context: Context): String = prefs(context).getString(KEY, "") ?: ""

    @Synchronized
    fun clear(context: Context) {
        prefs(context).edit().remove(KEY).apply()
    }
}
