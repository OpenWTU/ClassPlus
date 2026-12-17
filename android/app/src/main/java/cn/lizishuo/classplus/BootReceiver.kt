package cn.lizishuo.classplus

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * 开机自启。
 *
 * 开机后做两件事：恢复 15 分钟轮询、恢复前台服务。
 * 不做"后台静默拉起 Activity"那一套 —— Android 10+ 已经禁止，
 * 硬做会触发"后台弹出界面"的权限弹窗，用户以为中招了。
 *
 * `BOOT_COMPLETED` 之外还要收 `MY_PACKAGE_REPLACED`：
 * 更新 APK 后系统会杀掉所有服务，不重装自己就再也起不来了 ——
 * 这是自更新方案最容易被忽略的一环。
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        when (intent?.action) {
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            "android.intent.action.QUICKBOOT_POWERON",
            -> {
                AppState.init(context)
                TokenStore.init(context)
                /**
                 * 开机只排 WorkManager，**不直接起前台服务**。
                 *
                 * 两个原因：
                 *   1. Android 12+ 对从后台（含 BOOT_COMPLETED）启动前台服务有
                 *      严格限制，虽然受允许类型里包含 location，但各厂商 ROM
                 *      的实现不一致，失败率不低
                 *   2. 开机时用户可能还没授予定位权限，而 location 类型
                 *      前台服务会因此直接失败
                 *
                 * 让 WorkManager 先把 15 分钟轮询跑起来（这条路径系统保证），
                 * 前台服务等用户真正打开 App 时再起 —— 那时权限状态是确定的。
                 */
                PollWorker.schedule(context)
                /**
                 * 开机尝试拉起常驻服务。
                 *
                 * 之前把这一步去掉了，理由是 `dataSync` 类型被 BOOT_COMPLETED 禁止。
                 * 但服务类型已经改成按权限动态选（没权限时用 `specialUse`），
                 * 而 `specialUse` **不在**启动限制名单里
                 * （名单是 dataSync / camera / mediaPlayback / phoneCall /
                 *  mediaProjection / microphone）。
                 *
                 * `RealtimeService.start()` 内部有 try/catch，失败只会记日志，
                 * 不会连累开机广播。各厂商 ROM 的额外限制也由它兜住。
                 */
                if (RealtimeService.isEnabled(context) && TokenStore.hasSession()) {
                    // Android 14+ 后台（含 BOOT_COMPLETED）不能起 while-in-use location FGS：
                    // 传 fromBoot，让服务用 connectedDevice/specialUse 类型并跳过定位采集，直到用户回前台
                    RealtimeService.start(context, fromBoot = true)
                }
                WorkerLog.add(context, "boot: ${intent.action} 已恢复后台任务")
            }
        }
    }
}
