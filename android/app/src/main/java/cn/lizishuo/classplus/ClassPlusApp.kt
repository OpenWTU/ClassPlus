package cn.lizishuo.classplus

import android.app.Application

/**
 * Application：只做全局初始化，不启任何后台任务。
 *
 * 为什么不在 `onCreate` 里起服务：
 * 每次进程被拉起（包括被 Worker、被推送唤醒）都会走这里，
 * 在这里 startForegroundService 会撞上 Android 12+ 的后台启动限制，
 * 抛 `ForegroundServiceStartNotAllowedException` 且难以复现。
 *
 * 正确的时机是：Activity 可见时（MainActivity.onResume）、
 * 开机广播（BootReceiver）、或用户主动点开关。
 */
class ClassPlusApp : Application() {
    override fun onCreate() {
        super.onCreate()
        AppState.init(this)
        TokenStore.init(this)
        NotifyHelper.ensureChannels(this)
        // 崩溃上报：把未捕获异常记下来，下次启动时补传
        installCrashHandler()
    }

    private fun installCrashHandler() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                WorkerLog.add(this, "崩溃: ${error.javaClass.simpleName} ${error.message ?: ""}")
                ApiClient.reportCrashSync(this, error)
            } catch (e: Exception) {
                // 上报失败绝不能掩盖原始崩溃
            }
            previous?.uncaughtException(thread, error)
        }
    }
}
