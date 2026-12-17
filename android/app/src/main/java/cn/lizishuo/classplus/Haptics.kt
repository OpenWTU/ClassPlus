package cn.lizishuo.classplus

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/**
 * 触觉反馈。
 *
 * ## 为什么专门做这个
 *
 * 班委用扫码代签时是**连续扫十几个人**，如果每扫一个都要抬头看屏幕确认
 * "成功了没"，效率和准确率都会掉。一段短促的触觉反馈能让"成功"这件事
 * 在口袋里被感知到，眼睛可以一直盯着排队的人。
 *
 * ## Android 16 的组合能力
 *
 * 特性页把它写作 `VibrationEffect.Compositions`，但**那个类不存在**
 * （实测 android.jar 里只有 `VibrationEffect$Composition`）。
 * 正确用法是 `VibrationEffect.startComposition()`：
 *
 * ```java
 * VibrationEffect effect = VibrationEffect.startComposition()
 *     .addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, 0.6f)
 *     .addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 1.0f, 60)
 *     .compose();
 * ```
 *
 * 原始原语比 `createWaveform` 的"开多久关多久"细腻得多，
 * 且不同机型会映射到自己的马达能力上。
 */
object Haptics {

    /** 一次"成功"：轻 tick 起手，60ms 后一下实的 click —— 听起来是"哒-哒" */
    fun success(context: Context) {
        if (Build.VERSION.SDK_INT >= 36) {
            composition(
                context,
                listOf(
                    // (原语, 强度, 相对上一段的延迟)
                    Triple(VibrationEffect.Composition.PRIMITIVE_TICK, 0.6f, 0),
                    Triple(VibrationEffect.Composition.PRIMITIVE_CLICK, 1.0f, 60),
                ),
            )
        } else {
            // 低版本：退化成一次预定义 tick，聊胜于无
            predefined(context, VibrationEffect.EFFECT_TICK)
        }
    }

    /** 失败/被拒：两下低沉的 thud，避免和成功混淆 */
    fun failure(context: Context) {
        if (Build.VERSION.SDK_INT >= 36) {
            composition(
                context,
                listOf(
                    Triple(VibrationEffect.Composition.PRIMITIVE_THUD, 0.8f, 0),
                    Triple(VibrationEffect.Composition.PRIMITIVE_THUD, 0.8f, 90),
                ),
            )
        } else {
            predefined(context, VibrationEffect.EFFECT_DOUBLE_CLICK)
        }
    }

    @android.annotation.SuppressLint("NewApi")
    private fun composition(
        context: Context,
        steps: List<Triple<Int, Float, Int>>,
    ) {
        try {
            val c = VibrationEffect.startComposition()
            for ((primitive, scale, delay) in steps) {
                if (delay <= 0) {
                    c.addPrimitive(primitive, scale)
                } else {
                    /**
                     * 四参重载：`(原语, 强度, 延迟类型, 延迟毫秒)`。
                     *
                     * 用 `DELAY_TYPE_RELATIVE_START_OFFSET` —— 相对**上一段的起点**
                     * 延后，这样整段节奏是固定的，不会因为某个原语本身长短不同
                     * 而被拉开或挤在一起。
                     */
                    c.addPrimitive(
                        primitive,
                        scale,
                        VibrationEffect.Composition.DELAY_TYPE_RELATIVE_START_OFFSET,
                        delay,
                    )
                }
            }
            vibrator(context)?.vibrate(c.compose())
        } catch (e: Exception) {
            // 没有马达 / 被系统禁用：静默。触觉只是锦上添花
        }
    }

    private fun predefined(context: Context, effectId: Int) {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                vibrator(context)?.vibrate(VibrationEffect.createPredefined(effectId))
            } else {
                // createPredefined 是 API 29 才有的；minSdk 26/27/28 退回一次短振动，
                // 直接调用会在旧系统上抛 NoSuchMethodError（Error，catch 不到）。
                @Suppress("DEPRECATION")
                vibrator(context)?.vibrate(30L)
            }
        } catch (e: Exception) {
            // 同上
        }
    }

    private fun vibrator(context: Context): Vibrator? = try {
        if (Build.VERSION.SDK_INT >= 31) {
            (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)
                ?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
    } catch (e: Exception) {
        null
    }
}
