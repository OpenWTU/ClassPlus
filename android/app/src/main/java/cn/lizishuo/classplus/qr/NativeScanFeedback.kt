package cn.lizishuo.classplus.qr

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/**
 * 原生扫码结果反馈：浮层配色、文案前缀与振动模式。
 * 原生扫码页打开时由 Activity 显示页内浮层；页面已关闭时由 MainActivity 振动。
 */
object NativeScanFeedback {

    fun color(kind: String): Int = when (kind) {
        "success" -> 0xFF16A34A.toInt()
        "error" -> 0xFFDC2626.toInt()
        "warning" -> 0xFFD97706.toInt()
        else -> 0xFF0284C7.toInt()
    }

    fun text(kind: String, message: String): String {
        val mark = when (kind) {
            "success" -> "✓ "
            "error" -> "✕ "
            "warning" -> "! "
            else -> "i "
        }
        return mark + message
    }

    fun vibrate(context: Context, kind: String) {
        val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
        if (vibrator == null || !vibrator.hasVibrator()) return
        val pattern: LongArray = when (kind) {
            "success" -> longArrayOf(0, 38, 55, 38)
            "warning" -> longArrayOf(0, 90)
            "error" -> longArrayOf(0, 70, 50, 70)
            else -> longArrayOf(0, 30)
        }
        try {
            vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1))
        } catch (_: Exception) {
            /* 个别 ROM 振动服务异常不影响扫码 */
        }
    }
}
