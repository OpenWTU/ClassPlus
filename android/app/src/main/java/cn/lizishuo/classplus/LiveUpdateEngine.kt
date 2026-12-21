package cn.lizishuo.classplus

/**
 * Android 16+ Live Updates（实时更新通知）状态机与分段进度计算引擎。
 *
 * 本模块不依赖任何 Android Framework 类，可直接在 JVM 单元测试中全量验证。
 * 负责将签到窗口的时间区间、是否开启签退与当前时刻收敛为：
 * - 精准相位（`LiveUpdatePhase`）
 * - 0–100 线性进度与多段权重（`segments`：正常段 / 迟到段 / 课中段 / 签退段）
 * - 严格 ≤ 7 字符的状态栏短文案（`shortCriticalText`），防止状态栏胶囊被系统截断成纯图标
 * - 相位跃迁提醒判定（`shouldAlert`），仅在进入可操作窗口瞬间提醒，杜绝每分钟震动骚扰
 */
enum class LiveUpdatePhase {
    PRE_OPEN,
    CHECKIN_NORMAL,
    CHECKIN_LATE,
    IN_CLASS,
    CHECKOUT_OPEN,
    COMPLETED,
}

data class LiveUpdateWindow(
    val activityTitle: String,
    val openAtMs: Long,
    val normalEndMs: Long,
    val lateEndMs: Long,
    val checkoutOpenMs: Long?,
    val checkoutEndMs: Long?,
    val checkedIn: Boolean,
    val checkedOut: Boolean,
    val link: String = "/checkin",
)

data class LiveUpdateRenderModel(
    val phase: LiveUpdatePhase,
    val progress: Int,
    val segments: List<Int>,
    val shortCriticalText: String,
    val title: String,
    val text: String,
    val bigText: String,
    val requestPromoted: Boolean,
    val actions: List<NotificationAction>,
)

object LiveUpdateEngine {

    /**
     * 计算当前时刻的 Live Update 渲染模型；若活动已结束或尚未进入展示期返回 null。
     */
    fun compute(window: LiveUpdateWindow, nowMs: Long): LiveUpdateRenderModel? {
        val totalEndMs = window.checkoutEndMs ?: window.lateEndMs
        if (nowMs > totalEndMs) return null
        /*
          未签到且已过迟到补签截止：这次签到已经错过，不能再显示"补签中"
          直到签退结束（签退只属于已签到的人）。返回 null 让调用方回退普通通知。
        */
        if (!window.checkedIn && nowMs > window.lateEndMs) return null

        val phase = resolvePhase(window, nowMs)
        val totalSpan = (totalEndMs - window.openAtMs).coerceAtLeast(60_000L)
        val elapsed = (nowMs - window.openAtMs).coerceIn(0L, totalSpan)
        val progress = ((elapsed * 100L) / totalSpan).toInt().coerceIn(0, 100)
        val segments = computeSegments(window)

        val remainMin = when (phase) {
            LiveUpdatePhase.PRE_OPEN -> minutesLeft(window.openAtMs, nowMs)
            LiveUpdatePhase.CHECKIN_NORMAL -> minutesLeft(window.normalEndMs, nowMs)
            LiveUpdatePhase.CHECKIN_LATE -> minutesLeft(window.lateEndMs, nowMs)
            LiveUpdatePhase.IN_CLASS -> minutesLeft(window.checkoutOpenMs ?: totalEndMs, nowMs)
            LiveUpdatePhase.CHECKOUT_OPEN -> minutesLeft(window.checkoutEndMs ?: totalEndMs, nowMs)
            LiveUpdatePhase.COMPLETED -> 0
        }

        val shortText = formatShortChip(phase, remainMin)
        val title = when (phase) {
            LiveUpdatePhase.PRE_OPEN -> "即将开签 · ${window.activityTitle}"
            LiveUpdatePhase.CHECKIN_NORMAL -> "签到进行中 · ${window.activityTitle}"
            LiveUpdatePhase.CHECKIN_LATE -> "迟到补签中 · ${window.activityTitle}"
            LiveUpdatePhase.IN_CLASS -> "已签到 · ${window.activityTitle}"
            LiveUpdatePhase.CHECKOUT_OPEN -> "签退开放 · ${window.activityTitle}"
            LiveUpdatePhase.COMPLETED -> "考勤已完成 · ${window.activityTitle}"
        }
        val text = when (phase) {
            LiveUpdatePhase.PRE_OPEN -> "距开签还有 ${remainMin} 分钟"
            LiveUpdatePhase.CHECKIN_NORMAL -> "正常签到剩余 ${remainMin} 分钟"
            LiveUpdatePhase.CHECKIN_LATE -> "迟到窗口剩余 ${remainMin} 分钟，请尽快补签"
            LiveUpdatePhase.IN_CLASS -> if (window.checkoutOpenMs != null) {
                "距签退开放还有 ${remainMin} 分钟"
            } else {
                "本次签到已完成"
            }
            LiveUpdatePhase.CHECKOUT_OPEN -> "签退剩余 ${remainMin} 分钟"
            LiveUpdatePhase.COMPLETED -> "签到与签退均已登记完成"
        }

        val actions = when (phase) {
            LiveUpdatePhase.CHECKIN_NORMAL -> listOf(NotificationAction("去签到", window.link))
            LiveUpdatePhase.CHECKIN_LATE -> listOf(NotificationAction("去补签", window.link))
            LiveUpdatePhase.CHECKOUT_OPEN -> listOf(NotificationAction("去签退", window.link))
            else -> listOf(NotificationAction("查看详情", window.link))
        }

        return LiveUpdateRenderModel(
            phase = phase,
            progress = progress,
            segments = segments,
            shortCriticalText = shortText,
            title = title,
            text = text,
            bigText = "${window.activityTitle}：$text",
            requestPromoted = phase != LiveUpdatePhase.COMPLETED,
            actions = actions,
        )
    }

    /** 仅在跃迁至需要用户立即行动的相位时发出一次提示音/震动 */
    fun shouldAlert(previous: LiveUpdatePhase?, current: LiveUpdatePhase): Boolean {
        if (previous == current) return false
        return current == LiveUpdatePhase.CHECKIN_NORMAL ||
            current == LiveUpdatePhase.CHECKIN_LATE ||
            current == LiveUpdatePhase.CHECKOUT_OPEN
    }

    /** 将状态栏短文案严格控制在 ≤ 7 个字符内，确保系统药丸完整展示 */
    fun formatShortChip(phase: LiveUpdatePhase, remainMin: Int): String {
        val m = remainMin.coerceIn(0, 999)
        val raw = when (phase) {
            LiveUpdatePhase.PRE_OPEN -> "待${m}m"
            LiveUpdatePhase.CHECKIN_NORMAL -> "签${m}m"
            LiveUpdatePhase.CHECKIN_LATE -> "迟${m}m"
            LiveUpdatePhase.IN_CLASS -> "课${m}m"
            LiveUpdatePhase.CHECKOUT_OPEN -> "退${m}m"
            LiveUpdatePhase.COMPLETED -> "已完签"
        }
        return raw.take(7)
    }

    private fun resolvePhase(window: LiveUpdateWindow, nowMs: Long): LiveUpdatePhase {
        if (window.checkedOut) return LiveUpdatePhase.COMPLETED
        if (nowMs < window.openAtMs) return LiveUpdatePhase.PRE_OPEN
        if (!window.checkedIn) {
            return if (nowMs <= window.normalEndMs) {
                LiveUpdatePhase.CHECKIN_NORMAL
            } else {
                LiveUpdatePhase.CHECKIN_LATE
            }
        }
        val outOpen = window.checkoutOpenMs
        if (outOpen != null) {
            return if (nowMs >= outOpen) LiveUpdatePhase.CHECKOUT_OPEN else LiveUpdatePhase.IN_CLASS
        }
        return LiveUpdatePhase.COMPLETED
    }

    private fun computeSegments(window: LiveUpdateWindow): List<Int> {
        val out = mutableListOf<Int>()
        val normalMin = ((window.normalEndMs - window.openAtMs) / 60_000L).toInt().coerceAtLeast(1)
        val lateMin = ((window.lateEndMs - window.normalEndMs) / 60_000L).toInt().coerceAtLeast(1)
        out.add(normalMin)
        out.add(lateMin)
        val outOpen = window.checkoutOpenMs
        val outEnd = window.checkoutEndMs
        if (outOpen != null && outEnd != null && outEnd > window.lateEndMs) {
            val midMin = ((outOpen - window.lateEndMs) / 60_000L).toInt().coerceAtLeast(0)
            if (midMin > 0) out.add(midMin)
            val checkoutMin = ((outEnd - outOpen) / 60_000L).toInt().coerceAtLeast(1)
            out.add(checkoutMin)
        }
        return out
    }

    private fun minutesLeft(targetMs: Long, nowMs: Long): Int {
        val diff = (targetMs - nowMs).coerceAtLeast(0L)
        return ((diff + 59_999L) / 60_000L).toInt()
    }
}
