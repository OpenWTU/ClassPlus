package cn.lizishuo.classplus

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * 15 分钟保底轮询。
 *
 * ## 为什么前台服务之外还要它
 *
 * 前台服务会被厂商管家杀掉，而且用户可能主动关掉"后台运行"。
 * 但**签到提醒不能因此消失** —— 那是最要紧的一类通知。
 *
 * WorkManager 的周期任务是系统级调度，比自建定时器活得久得多。
 * 15 分钟是它的下限（再短也做不到）。
 *
 * ## 它不采证据
 *
 * 这里只拉通知。采集必须有前台服务（定位/蓝牙的类型限制），
 * 在 Worker 里做会直接抛 SecurityException。
 * 这个边界必须清楚：Worker 负责"别忘了通知"，服务负责"记到场"。
 */
class PollWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        AppState.init(applicationContext)
        TokenStore.init(applicationContext)

        /**
         * 逻辑全部在 `NoticePoller` 里 —— 前台服务用的也是同一份。
         * 原来这里和 `PresenceForegroundService.pollOnce()` 各写了一遍，
         * 两份代码一起带着"前台时游标照样前进、通知永久丢失"的 bug。
         */
        /**
         * 15 分钟兜底里，**顺带刷新签到常驻通知与桌面小组件**。
         *
         * 它们原来只在 `PresenceForegroundService` 的 60 秒循环里刷新：
         * 服务被厂商管家杀掉后，签到窗口的倒计时通知会**冻在旧状态**
         * （甚至一直停在"还剩 5 分钟"），小组件同理 —— 而这两样恰恰是
         * 用户最依赖的。Worker 是系统级调度、活得比服务久，让它顺手接住。
         *
         * 粒度只有 15 分钟，做不到秒级倒计时；但"冻住不动"比"慢一点"糟得多。
         */
        try {
            CheckinNotifier.refresh(applicationContext)
            WidgetData.refresh(applicationContext)
        } catch (e: Exception) {
            WorkerLog.add(applicationContext, "worker: 通知/小组件刷新失败 ${e.message}")
        }

        return when (NoticePoller.pollOnce(applicationContext)) {
            // 前台跳过：不是失败，不要重试（重试也还是前台）
            NoticePoller.Result.SKIPPED_FOREGROUND -> Result.success()
            NoticePoller.Result.NO_SESSION -> Result.success()
            NoticePoller.Result.PRIMED -> Result.success()
            NoticePoller.Result.DELIVERED -> Result.success()
            NoticePoller.Result.UP_TO_DATE -> Result.success()
            // 只有网络/服务端失败才重试
            NoticePoller.Result.FAILED -> Result.retry()
        }
    }

    companion object {
        private const val PERIODIC = "cp_poll_periodic"
        private const val ONCE = "cp_poll_once"

        fun schedule(context: Context) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val request = PeriodicWorkRequestBuilder<PollWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                PERIODIC,
                ExistingPeriodicWorkPolicy.UPDATE,
                request,
            )
        }

        /** 回到前台时立刻补一次（用户最可能在这时候等通知） */
        fun runOnceNow(context: Context) {
            val request = OneTimeWorkRequestBuilder<PollWorker>()
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build(),
                )
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                ONCE,
                ExistingWorkPolicy.REPLACE,
                request,
            )
        }
    }
}
