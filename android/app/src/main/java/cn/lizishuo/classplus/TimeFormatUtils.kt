package cn.lizishuo.classplus

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt

/**
 * 统一的 ISO-8601 时间解析、时钟格式化与窗口进度计算工具。
 */
internal object TimeFormatUtils {
    private val CLOCK_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

    /** ISO-8601 字符串转毫秒时间戳，非法输入返回 null。 */
    fun parseIso(raw: String?): Long? {
        if (raw.isNullOrBlank()) return null
        return try {
            Instant.parse(raw).toEpochMilli()
        } catch (_: Exception) {
            null
        }
    }

    /** 毫秒时间戳格式化为本地 `HH:mm`。 */
    fun formatClock(epochMs: Long): String = try {
        Instant.ofEpochMilli(epochMs)
            .atZone(ZoneId.systemDefault())
            .format(CLOCK_FMT)
    } catch (_: Exception) {
        ""
    }

    /** 区间进度百分比（0–100）；区间无效返回 null。 */
    fun windowProgress(startMs: Long, endMs: Long, nowMs: Long = System.currentTimeMillis()): Int? {
        val total = endMs - startMs
        if (total <= 0L) return null
        val elapsed = (nowMs - startMs).coerceIn(0L, total)
        return ((elapsed.toDouble() / total) * 100).roundToInt().coerceIn(0, 100)
    }
}
