package cn.lizishuo.classplus

import android.content.Context

/**
 * 设备与包信息，给上报与排障用。
 */
object AppInfo {
    fun versionCode(context: Context): Int = try {
        context.packageManager.getPackageInfo(context.packageName, 0).let { pkg ->
            if (android.os.Build.VERSION.SDK_INT >= 28) pkg.longVersionCode.toInt() else @Suppress("DEPRECATION") pkg.versionCode
        }
    } catch (e: Exception) {
        0
    }

    fun versionName(context: Context): String = try {
        context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "0"
    } catch (e: Exception) {
        "0"
    }

    /**
     * UA 后缀。
     *
     * **故意不含版本号**：网页的 `lib/device.ts` 把 UA 哈希进 `deviceId`，
     * 版号进 UA 会让每次升级都换 deviceId，设备风控会把同一个人
     * 反复判成"新设备"。
     */
    fun uaSuffix(context: Context): String = " ClassPlusApp/1.0"

    /** 设备标识（Android ID）。换机会变，重装不变 —— 够用 */
    fun deviceId(context: Context): String {
        val raw = android.provider.Settings.Secure.getString(
            context.contentResolver,
            android.provider.Settings.Secure.ANDROID_ID,
        ) ?: ""
        return raw.ifBlank { "unknown-${android.os.Build.MODEL.hashCode()}" }
    }

    fun brand(): String = android.os.Build.BRAND ?: ""
    fun model(): String = android.os.Build.MODEL ?: ""
    fun sdk(): Int = android.os.Build.VERSION.SDK_INT
}
