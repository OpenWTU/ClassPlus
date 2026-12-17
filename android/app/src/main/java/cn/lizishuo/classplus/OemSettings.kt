package cn.lizishuo.classplus

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings

/**
 * 跳系统设置。
 *
 * ## 为什么要按厂商分
 *
 * 「自启动」这一项**没有标准入口**：AOSP 里根本不存在，
 * 而国产 ROM 各自藏在自己的管家 App 里。用户按通用指引找不到，
 * 就会认为"你这个 App 后台不行"。
 *
 * 所以这里对 MIUI / EMUI / ColorOS / vivo / Flyme 逐个给 Intent，
 * 跳不到就退到「应用详情页」（那个一定有）。
 * 全部失败返回 false，让网页显示文字指引 —— 比默默无反应好。
 */
object OemSettings {

    fun open(context: Context, kind: String): Boolean {
        val intent = when (kind) {
            /**
             * ⚠️ `kind` 的取值必须与网页 `SettingsTarget` 逐字一致
             * （`caps/misc.ts`）：`notify` / `autostart` / `accessibility` /
             * `install` / `calendar` / `app`。
             *
             * 之前这里写的是 `"notification"`，而网页传的是 `"notify"` ——
             * 不匹配就落到 `else` 分支打开"应用详情页"，
             * 看起来像"按钮点了但跳错地方"。这类字符串跨端约定
             * 没有任何编译期检查，只能靠注释盯住。
             */
            "notify", "notification" -> notificationSettings(context)
            "autostart" -> autostartIntent(context)
            "install" -> unknownSourcesIntent(context)
            "battery" -> batteryIntent(context)
            "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            "location" -> Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            else -> appDetailIntent(context)
        } ?: appDetailIntent(context)

        return try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            true
        } catch (e: Exception) {
            // 最后的兜底：应用详情页一定存在
            return try {
                context.startActivity(appDetailIntent(context).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                true
            } catch (e2: Exception) {
                false
            }
        }
    }

    /** 「安装未知应用」授权页（自更新必需） */
    private fun unknownSourcesIntent(context: Context): Intent? =
        if (Build.VERSION.SDK_INT >= 26) {
            Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}"),
            )
        } else {
            null
        }

    private fun appDetailIntent(context: Context): Intent =
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))

    private fun notificationSettings(context: Context): Intent =
        if (Build.VERSION.SDK_INT >= 26) {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        } else {
            appDetailIntent(context)
        }

    /**
     * 电池优化白名单。
     * 这一项是**通用**的（AOSP 就有），国产 ROM 也认，
     * 所以它比「自启动」更值得先引导 —— 跳转成功率接近 100%。
     */
    private fun batteryIntent(context: Context): Intent =
        Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${context.packageName}"))

    private fun autostartIntent(context: Context): Intent? {
        val candidates = when {
            isMiui() -> listOf(
                "com.miui.securitycenter/com.miui.permcenter.autostart.AutoStartManagementActivity",
            )
            isEmui() -> listOf(
                "com.huawei.systemmanager/com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
                "com.huawei.systemmanager/.appcontrol.activity.StartupAppControlActivity",
            )
            isColorOs() -> listOf(
                "com.coloros.safecenter/com.coloros.safecenter.permission.startup.StartupAppListActivity",
                "com.oppo.safe/.permission.startup.StartupAppListActivity",
            )
            isVivo() -> listOf(
                "com.vivo.permissionmanager/.activity.BgStartUpManagerActivity",
                "com.iqoo.secure/.safeguard.PurviewTabActivity",
            )
            isFlyme() -> listOf(
                "com.meizu.safe/.permission.SmartBGActivity",
            )
            else -> emptyList()
        }
        for (candidate in candidates) {
            val parts = candidate.split('/')
            if (parts.size != 2) continue
            val intent = Intent().apply {
                setClassName(parts[0], if (parts[1].startsWith(".")) parts[0] + parts[1] else parts[1])
            }
            if (intent.resolveActivity(context.packageManager) != null) return intent
        }
        return null
    }

    private fun isMiui(): Boolean = romContains("xiaomi") || romContains("redmi")
    private fun isEmui(): Boolean = romContains("huawei") || romContains("honor")
    private fun isColorOs(): Boolean = romContains("oppo") || romContains("realme") || romContains("oneplus")
    private fun isVivo(): Boolean = romContains("vivo") || romContains("iqoo")
    private fun isFlyme(): Boolean = romContains("meizu")

    private fun romContains(key: String): Boolean {
        val brand = (Build.BRAND + " " + Build.MANUFACTURER).lowercase()
        return brand.contains(key)
    }
}
