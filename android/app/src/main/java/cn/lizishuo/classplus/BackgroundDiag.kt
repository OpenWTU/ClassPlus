package cn.lizishuo.classplus

import android.app.ActivityManager
import android.app.job.JobScheduler
import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.app.usage.UsageStatsManager
import org.json.JSONArray
import org.json.JSONObject
import java.time.Duration

/**
 * 后台可靠性诊断。
 *
 * ## 解决什么问题
 *
 * 这个项目排查过**三次**"后台不工作"：
 *   · 后台会话没建立 → 轮询空转
 *   · 前台服务根本没启动 → 通知延迟 15 分钟
 *   · 权限缺失 → 采集静默失败
 *
 * 每次都是靠翻服务器 nginx 日志反推，一次要几十分钟。而系统其实**知道**
 * 为什么把你的任务压住了 —— Android 16 把这些原因开放出来了。
 *
 * ## 用到的 Android 16 能力
 *
 * `JobScheduler.getPendingJobReasons(int)` / `getPendingJobReasonStats(int)`：
 * 返回当前任务挂起的原因集合，以及原因对应的累计时长。
 *
 * 关键在于**拿得到 JobScheduler 的 jobId**：WorkManager 不给，但它排的
 * 任务就是我们自己 App 的 JobScheduler 任务，所以 `getAllPendingJobs()`
 * 能枚举出来（该方法只返回调用方自己的任务）。
 */
object BackgroundDiag {

    /** 把 WorkManager 的内部 service 认出来 —— 它的类名固定 */
    private const val WORKMANAGER_SERVICE = "SystemJobService"

    fun snapshot(context: Context): JSONObject {
        val out = JSONObject()
        out.put("sdk", Build.VERSION.SDK_INT)

        // ---- 省电与待机 ----
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        out.put("powerSaveMode", pm?.isPowerSaveMode ?: false)
        out.put("deviceIdle", pm?.isDeviceIdleMode ?: false)

        // ---- 应用待机分组（ACTIVE / WORKING_SET / FREQUENT / RARE / RESTRICTED）----
        out.put("standbyBucket", standbyBucketName(context))

        // ---- 后台受限（用户或系统在设置里关掉了后台）----
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        // isBackgroundRestricted 是 API 28；低版本直接报 false（没有这个概念）
        out.put(
            "backgroundRestricted",
            if (Build.VERSION.SDK_INT >= 28) am?.isBackgroundRestricted ?: false else false,
        )

        // ---- 通知 ----
        out.put("notificationsEnabled", NotifyHelper.canNotify(context))

        // ---- 任务挂起原因 ----
        out.put("jobs", jobReasons(context))

        return out
    }

    /**
     * 枚举本 App 的 JobScheduler 任务并读挂起原因。
     *
     * 之所以能拿到 WorkManager 的任务：`getAllPendingJobs()` 的作用域是
     * **调用方应用自己**，而 WorkManager 排的任务就挂在我们名下。
     */
    private fun jobReasons(context: Context): JSONArray {
        val arr = JSONArray()
        if (Build.VERSION.SDK_INT < 36) return arr

        val js = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler ?: return arr
        val jobs = try {
            js.allPendingJobs
        } catch (e: Exception) {
            return arr
        }

        for (job in jobs) {
            val service = try {
                job.service?.className ?: ""
            } catch (e: Exception) {
                ""
            }
            val item = JSONObject()
            item.put("jobId", job.id)
            item.put("isWorkManager", service.contains(WORKMANAGER_SERVICE))
            item.put(
                "intervalMin",
                if (job.intervalMillis > 0) (job.intervalMillis / 60_000L).toInt() else 0,
            )

            /**
             * `getPendingJobReasons` 可能抛（比如 jobId 已失效），
             * 也可能返回空数组表示"没有阻塞，等着跑"。两者要区分开：
             * 空数组 = 正常，异常 = 未知。
             */
            try {
                val reasons = js.getPendingJobReasons(job.id)
                val names = JSONArray()
                // 只在"真的被系统限制"时给 blocking=true；正常排队不算
                var blocking = false
                for (r in reasons) {
                    names.put(reasonName(r))
                    if (isBlocking(r)) blocking = true
                }
                item.put("reasons", names)
                item.put("blocking", blocking)

                // 累计时长：能看出"到底被压了多久"
                // getPendingJobReasonStats 是 API 37 才有的；36.x 上调用会
                // NoSuchMethodError（Error 接不住），必须按版本守卫。
                if (Build.VERSION.SDK_INT >= 37) {
                    try {
                        val stats = js.getPendingJobReasonStats(job.id)
                        val durations = JSONObject()
                        for ((code, dur) in stats) {
                            durations.put(reasonName(code), formatDuration(dur))
                        }
                        item.put("durations", durations)
                    } catch (e: Exception) {
                        // 个别 ROM 不支持，忽略
                    }
                }
            } catch (e: Exception) {
                item.put("reasons", JSONArray())
                item.put("error", e.javaClass.simpleName)
            }
            arr.put(item)
        }
        return arr
    }

    /**
     * 原因码转成人话。
     *
     * ## 数字为什么必须核对 android.jar
     *
     * 常量是 API 36 才有的，低版本引用 `JobScheduler.PENDING_JOB_REASON_*`
     * 会类加载失败，所以这里只能写字面量 —— 而字面量写错**不会报错**，
     * 只会安静地把原因说错。上一版就是凭印象排的顺序，从 8 开始整体错位：
     *
     *     9  实际是 CONSTRAINT_MINIMUM_LATENCY（周期任务还没到点，正常）
     *        却显示成「等设备空闲退出」—— 看起来像被系统压住，
     *        而同一屏的「应用分组 active（活跃）」说明根本没被压，
     *        两句话互相打脸。
     *
     * 下面这组值来自 `javap -constants android.app.job.JobScheduler`
     * （platforms/android-37.2/android.jar），改之前请重新核。注意
     * DEADLINE 是 16 而不是 8，以及 EXECUTING/INVALID_JOB_ID 是负数。
     */
    private fun reasonName(code: Int): String = when (code) {
        -2 -> "任务号已失效"
        -1 -> "正在执行"
        0 -> "未定义"
        1 -> "应用自己挂起"
        2 -> "应用分组降级"
        3 -> "后台受限"
        4 -> "等电量不太低"
        5 -> "等充电"
        6 -> "等网络"
        7 -> "等内容触发器"
        8 -> "等设备空闲"
        9 -> "等最小延迟到期"
        10 -> "等预取"
        11 -> "等存储空间充足"
        12 -> "设备状态不满足"
        13 -> "系统调度优化"
        14 -> "超出执行配额"
        15 -> "用户手动挂起"
        16 -> "等截止时间"
        else -> "原因码 $code"
    }

    /**
     * 这个原因算不算「真的被系统限制」。
     *
     * 只有这几种才需要用户去改设置；其余都是**任务自己在排队**
     * （周期没到点、等网络、正在跑、系统统一安排），属于健康状态。
     * 不区分的话，一个完全正常的 15 分钟周期任务也会被报成红色警告。
     */
    private fun isBlocking(code: Int): Boolean = when (code) {
        2, 3, 14, 15 -> true   // 分组降级 / 后台受限 / 配额 / 用户挂起
        else -> false
    }

    private fun formatDuration(d: Duration): String {
        val min = d.toMinutes()
        return when {
            min >= 60 -> "${min / 60}小时${min % 60}分"
            min > 0 -> "${min}分"
            else -> "${d.seconds}秒"
        }
    }

    private fun standbyBucketName(context: Context): String {
        // appStandbyBucket 是 API 28；低版本返回 unknown
        if (Build.VERSION.SDK_INT < 28) return "unknown"
        val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
            ?: return "unknown"
        return try {
            when (usm.appStandbyBucket) {
                UsageStatsManager.STANDBY_BUCKET_ACTIVE -> "active（活跃）"
                UsageStatsManager.STANDBY_BUCKET_WORKING_SET -> "working_set（常用）"
                UsageStatsManager.STANDBY_BUCKET_FREQUENT -> "frequent（偶尔）"
                UsageStatsManager.STANDBY_BUCKET_RARE -> "rare（很少用）"
                45 -> "restricted（受限）"
                else -> "bucket=${usm.appStandbyBucket}"
            }
        } catch (e: Exception) {
            "unknown"
        }
    }

    /** 开机以来的分钟数，帮助判断"最后一次跑是什么时候" */
    fun uptimeMinutes(): Long = SystemClock.elapsedRealtime() / 60_000L
}
