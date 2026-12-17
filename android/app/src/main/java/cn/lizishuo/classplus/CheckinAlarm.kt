package cn.lizishuo.classplus

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import kotlinx.coroutines.runBlocking
import org.json.JSONObject

/**
 * 签到窗口的**精确唤醒**。
 *
 * ## 为什么光有前台服务不够
 *
 * 服务被杀之后只有两条退路：
 *   · `PollWorker` —— WorkManager 的系统下限是 **15 分钟**，还可能被 Doze 推后
 *   · `START_STICKY` —— 厂商管家照样能按住不让重启
 *
 * 一段 30 分钟的自习，15 分钟的误差就可能整段错过；而"该签到了"这件事
 * 差 5 分钟就没意义了。所以这里在**窗口开放前 1 分钟**设一个精确闹钟，
 * 到点直接刷新常驻通知（顺带把后续闹钟接着排上）。
 *
 * ## 精度分级（不硬要权限）
 *
 * Android 12+ 起精确闹钟需要用户在系统里允许（`SCHEDULE_EXACT_ALARM`）。
 * 不允许时**不降级成"不发"**，而是用 `setAndAllowWhileIdle`（不精确，
 * Doze 里最坏晚几分钟）—— 有总比没有强，且不会因为权限没给就静默失效。
 */
object CheckinAlarm {

    const val ACTION = "cn.lizishuo.classplus.CHECKIN_ALARM"
    private const val RC = 9101
    /** 提前量：窗口开放前 1 分钟，够人掏手机 */
    private const val LEAD_MS = 60_000L
    /** 闹钟只排 6 小时内的：太远的排了也会被系统/删进程清掉 */
    private const val MAX_AHEAD_MS = 6 * 60 * 60 * 1000L

    /** 系统是否允许精确闹钟（<31 恒为 true） */
    fun canScheduleExact(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < 31) return true
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        return am.canScheduleExactAlarms()
    }

    /**
     * 按 `/checkin/todo` 的 `nextAt` 排下一次。
     *
     * 单独成一个函数（而不是在 refresh 里内联）的原因：
     * 出问题时可以直接看日志里的这一行，不用顺着通知逻辑猜。
     */
    fun scheduleFromSnapshot(context: Context, snapshot: JSONObject?) {
        try {
            val now = System.currentTimeMillis()
            var target = Long.MAX_VALUE

            /*
             * ① 签到窗口开放（nextAt = 所有 before 活动里最早的 openFrom）。
             *   提前 1 分钟叫醒，让人有时间掏手机。
             */
            val nextAt = snapshot?.optString("nextAt")?.takeIf { it.isNotBlank() }
                ?.let { iso(it) }
            if (nextAt != null && nextAt > now) {
                /*
                 * 已进入「开放前 1 分钟」的提前量窗口但窗口还没开：
                 * 排到真正的开放时刻，而不是排 now + 1s。
                 * 否则每次刷新都会触发一次 1 秒后的闹钟。
                 */
                val t = if (nextAt - LEAD_MS <= now) nextAt else nextAt - LEAD_MS
                target = minOf(target, t)
            }

            /*
             * ② 签退窗口开放（仅 allowCheckout 的活动）。
             *
             * 之前只排签到（nextAt 只含 before 的 openFrom）—— 签退到点没有
             * 本地提醒，服务已签到的人只能靠 60 秒周期的常驻通知自己发现。
             * 现在：已签到（myCheckin 存在）、还没签退（myCheckout 为空）、
             * 处于 checkin/late 相位 → 排到 `windows.lateUntil`（= endAt − W，
             * 签退从此开始）之后一点点，保证刷新时相位已经是 checkout。
             */
            val items = snapshot?.optJSONArray("items")
            if (items != null) {
                for (i in 0 until items.length()) {
                    val it = items.optJSONObject(i) ?: continue
                    if (!it.optBoolean("allowCheckout", false)) continue
                    if (it.optJSONObject("myCheckin") == null) continue
                    if (it.optJSONObject("myCheckout") != null) continue
                    val phase = it.optString("phase")
                    if (phase != "checkin" && phase != "late") continue
                    val until = it.optJSONObject("windows")?.optString("lateUntil")?.let { iso(it) } ?: continue
                    val at = until + 1_500L
                    if (at > now) target = minOf(target, at)
                }
            }

            if (target == Long.MAX_VALUE) {
                cancel(context)
                WorkerLog.add(context, "alarm: 无待办窗口，已清空")
                return
            }
            scheduleAt(context, target)
        } catch (e: Exception) {
            WorkerLog.add(context, "alarm: 排程异常 ${e.message}")
        }
    }

    /** 直接排到某个时刻（毫秒）。已过期就清掉旧闹钟，不再排程 */
    private fun scheduleAt(context: Context, atMs: Long) {
        val now = System.currentTimeMillis()
        if (atMs <= now) {
            cancel(context)
            return
        }
        val target = atMs
        if (target - now > MAX_AHEAD_MS) {
            // 排程被推到了 6 小时之外：清掉上一次留下的旧闹钟，
            // 否则它仍会在旧时刻触发，和「按最新快照校准」的语义不符。
            cancel(context)
            WorkerLog.add(context, "alarm: 目标太远，交给服务/轮询兜底")
            return
        }

        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val pi = pendingIntent(context)

        val exact = canScheduleExact(context)
        if (exact) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, target, pi)
        } else {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, target, pi)
        }
        WorkerLog.add(
            context,
            "alarm: 定在 ${((target - now) / 1000)}s 后（${if (exact) "精确" else "不精确：未授权"}）",
        )
    }

    fun cancel(context: Context) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        am.cancel(pendingIntent(context))
    }

    private fun pendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, CheckinAlarmReceiver::class.java).setAction(ACTION)
        return PendingIntent.getBroadcast(
            context,
            RC,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    /** 极小的 ISO 解析（服务端是 `2026-12-13T17:30:00+08:00` 这种） */
    private fun iso(raw: String): Long? = try {
        java.time.OffsetDateTime.parse(raw).toInstant().toEpochMilli()
    } catch (e: Exception) {
        try {
            java.time.Instant.parse(raw).toEpochMilli()
        } catch (e2: Exception) {
            null
        }
    }
}

/**
 * 闹钟到点：刷新一次签到通知（`refresh` 内部会顺手排下一次）。
 *
 * 广播接收器的生命周期很短，必须 `goAsync()` 才不会在 return 后被杀掉；
 * 网络请求放在后台线程，绝不能在主线程做。
 */
class CheckinAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        val app = context.applicationContext
        Thread {
            try {
                AppState.init(app)
                TokenStore.init(app)
                WorkerLog.add(app, "alarm: 到点触发")
                runBlocking { CheckinNotifier.refresh(app) }
            } catch (e: Exception) {
                WorkerLog.add(app, "alarm: 触发失败 ${e.message}")
            } finally {
                pending.finish()
            }
        }.start()
    }
}
