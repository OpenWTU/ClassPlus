package cn.lizishuo.classplus

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build

/**
 * 通知渲染层。
 *
 * ## 职责边界
 *
 * 这里只管"把 [NotificationSpec] 画成 Notification"。
 * **内容由调用方给**，投递时机、去重、状态机都在别处。
 *
 * 这样做的直接好处：阶段 3 加 Live Updates 时，只需要在 [render] 里
 * 按系统版本挑样式（ProgressStyle / 普通常驻），
 * 而"该显示什么"的逻辑（[CheckinNotifier]）完全不用动。
 *
 * ## 通道设计（四条）
 *
 * | 通道 | 用途 | 重要性 |
 * |---|---|---|
 * | `notices` | 班务通知 | DEFAULT |
 * | `checkin` | 签到提醒 / 到场建议 | HIGH |
 * | `checkin_live` | 签到窗口的常驻更新 | DEFAULT（**不能 MIN**） |
 * | `service` | 前台服务常驻 | LOW |
 *
 * `checkin_live` 单独一条的理由：Live Updates 要求通道 importance
 * **不能是 `IMPORTANCE_MIN`**，否则系统拒绝晋升。而我们要让用户
 * 能单独关掉"签到窗口常驻"、却保留"签到提醒" —— 合在一条通道里做不到。
 */
object NotifyHelper {

    const val CHANNEL_ID = "notices"
    const val CHANNEL_CHECKIN = "checkin"
    const val CHANNEL_LIVE = "checkin_live"
    const val CHANNEL_SERVICE = "service"

    /** 班务通知（多条合并成一条） */
    const val ID_NOTICE = 1001
    /** 「检测到你在教室」这类一次性建议 */
    const val ID_SUGGEST = 1002
    /** 前台服务常驻 */
    const val ID_SERVICE = 1003
    /** 应用更新 */
    const val ID_UPDATE = 1004
    /** 签到窗口常驻更新（同一 id 原地更新） */
    const val ID_CHECKIN_LIVE = 1005

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "班务通知", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "新通知、公告、调课"
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_CHECKIN, "签到提醒", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "签到开始与到场提示"
                enableVibration(true)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_LIVE, "签到窗口", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "签到/签退窗口内的常驻倒计时"
                setShowBadge(false)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_SERVICE, "后台运行", NotificationManager.IMPORTANCE_LOW).apply {
                description = "保持通知与签到采集所需，请勿关闭"
                setShowBadge(false)
            },
        )
    }

    /**
     * 通知权限是否已授予。
     *
     * 与 [canNotify] 的区别：这里**只看权限**，不看用户是否在系统里
     * 关掉了本应用的通知。用途不同：
     *   · [canNotify] 决定"要不要尝试发"
     *   · 这里决定"要不要去要权限"
     */
    fun hasPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < 33) return true
        return context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
    }

    /**
     * 启动时确保通知权限。
     *
     * ## 为什么必须有这一步（2026-12-09 修）
     *
     * Android 13 起 `POST_NOTIFICATIONS` 是**运行时权限**，不申请就一直是
     * 未授予状态 —— 而此时 `notify()` 不会报错，**通知被系统静默丢弃**。
     *
     * 之前 `requestPermission` 只定义在桥里（`JsBridge.requestNotificationPermission`），
     * 而网页从来没有调用过它。也就是说：**这个权限一次都没被请求过**，
     * 所有通知（班务、签到提醒、更新提示、前台服务常驻）在 Android 13+
     * 上全部不可见。用户只会说"没有通知"，查无可查。
     *
     * ## 为什么不每次启动都弹
     *
     * Android 在用户**拒绝两次**之后会静默忽略请求（不再弹窗）。
     * 所以这里记一个"问过了"的标记：只在第一次启动时请求，
     * 之后交给设置页的显式入口 + 系统设置页。
     */
    fun ensurePermission(activity: MainActivity) {
        if (hasPermission(activity)) return

        val prefs = activity.getSharedPreferences("cp_app", Context.MODE_PRIVATE)
        val asked = prefs.getBoolean(KEY_ASKED_NOTIFY, false)
        if (!asked) {
            prefs.edit().putBoolean(KEY_ASKED_NOTIFY, true).apply()
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7201)
            WorkerLog.add(activity, "通知权限：已发起首次请求")
        } else {
            // 已经问过但还是没有 → 用户拒绝过，只能引导去系统设置
            WorkerLog.add(activity, "通知权限：未授予（用户已拒绝过，需到系统设置开启）")
        }
    }

    /**
     * 网页设置页显式点击「请求授权」时走这里。
     *
     * 不能复用 [ensurePermission]：它按「只自动问一次」设计，首次启动问过
     * （哪怕用户拒绝）后就会跳过。网页的按钮是用户主动点的，必须真的再发
     * 一次系统授权请求，否则按钮静默无反应。
     */
    fun requestPermission(activity: MainActivity) {
        if (hasPermission(activity)) return
        val prefs = activity.getSharedPreferences("cp_app", Context.MODE_PRIVATE)
        val asked = prefs.getBoolean(KEY_ASKED_NOTIFY, false)
        // 首次启动没问过，或系统仍允许弹框（用户拒绝过一次）→ 再请求一次；
        // 已被永久拒绝（系统不再弹框）→ 直接引导去系统设置，避免按钮点了没反应。
        if (asked && !activity.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
            OemSettings.open(activity, "notify")
            return
        }
        prefs.edit().putBoolean(KEY_ASKED_NOTIFY, true).apply()
        activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7201)
    }

    private const val KEY_ASKED_NOTIFY = "asked_notify_permission"

    fun canNotify(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return nm.areNotificationsEnabled()
    }

    /* ------------------------------------------------------------------ 业务入口 */

    /**
     * 新通知：多条时显示数量。
     *
     * @param noticeId 最新那条的 id。点开后会把 `id <= noticeId` 的全部标已读
     *                 （用户点开通知基本等于"这批我看过了"）。
     */
    fun showNotice(context: Context, title: String, body: String, count: Int, noticeId: Long?) {
        if (!canNotify(context)) return
        ensureChannels(context)
        val text = if (count > 1) "$body（还有 ${count - 1} 条）" else body
        val delivered = deliver(
            context,
            NotificationSpec(
                id = ID_NOTICE,
                channel = CHANNEL_ID,
                title = title,
                text = text,
                bigText = text,
                link = "/notices",
                noticeId = noticeId,
            ),
        )
        /**
         * 记下「本应用真正展示过的那条通知 id」。
         *
         * MainActivity 是 exported 的；外部 App 可以伪造通知 Intent 的
         * extra（包括自证标记）并塞任意 noticeId，让壳用用户身份标已读。
         * 只接受这里记录过的 id、且消费一次即失效，伪造的 id 便无法命中。
         * 只有投递真的成功才落盘（权限在 canNotify 与 notify 之间被撤销时不写）。
         */
        if (delivered && noticeId != null) {
            context.getSharedPreferences("cp_app", Context.MODE_PRIVATE).edit()
                .putLong(KEY_LAST_NOTICE_ID, noticeId).apply()
        }
    }

    /** 最近一条真正展示过的班务通知 id（点开即已读的校验凭据） */
    private const val KEY_LAST_NOTICE_ID = "notify_last_notice_id"

    /**
     * 校验并消费「最近展示过的通知 id」。
     *
     * @return true 表示 id 确实是本应用最近展示的那一条（已消费，不能重放）
     */
    fun consumeShownNoticeId(context: Context, noticeId: Long): Boolean {
        val prefs = context.getSharedPreferences("cp_app", Context.MODE_PRIVATE)
        if (prefs.getLong(KEY_LAST_NOTICE_ID, 0L) != noticeId) return false
        prefs.edit().remove(KEY_LAST_NOTICE_ID).apply()
        return true
    }

    /**
     * 「检测到你在教室」。
     *
     * 每个窗口只提示一次 —— 反复弹会让人烦到关通知，
     * 那就连真正的签到提醒也收不到了。
     */
    fun maybeSuggestCheckin(
        context: Context,
        activityId: String,
        windowKind: String,
        confidence: Int,
    ) {
        if (!canNotify(context)) return
        val key = "suggested_${activityId}_$windowKind"
        val prefs = context.getSharedPreferences("cp_app", Context.MODE_PRIVATE)
        if (prefs.getBoolean(key, false)) return
        prefs.edit().putBoolean(key, true).apply()

        ensureChannels(context)
        val isOut = windowKind == "out"
        val body = if (isOut) {
            "检测到你在教室，记得签退（置信度 $confidence%）"
        } else {
            "检测到你在教室，可以签到了（置信度 $confidence%）"
        }
        deliver(
            context,
            NotificationSpec(
                id = ID_SUGGEST,
                channel = CHANNEL_CHECKIN,
                title = if (isOut) "该签退了" else "该签到了",
                text = body,
                bigText = body,
                link = "/checkin",
                // 重要性由 CHANNEL_CHECKIN 的 IMPORTANCE_HIGH 决定，不用 priority
                actions = listOf(NotificationAction(if (isOut) "去签退" else "去签到", "/checkin")),
            ),
        )
    }

    /** 前台服务的常驻通知（不能关，关掉服务就被系统杀） */
    fun buildServiceNotification(context: Context, text: String): Notification {
        ensureChannels(context)
        return build(
            context,
            NotificationSpec(
                id = ID_SERVICE,
                channel = CHANNEL_SERVICE,
                title = "ClassPlus 正在后台运行",
                text = text,
                link = "/",
                ongoing = true,
            ),
        )
    }

    /* ------------------------------------------------------------------ 渲染 */

    /** 渲染 + 投递；返回 true 表示系统已接受这次通知（用于「展示凭据」落盘） */
    fun deliver(context: Context, spec: NotificationSpec): Boolean {
        if (!canNotify(context)) return false
        return try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(spec.id, build(context, spec))
            true
        } catch (e: SecurityException) {
            // 权限在发出的瞬间被撤销：忽略，不要因此崩
            false
        }
    }

    /**
     * 把 [NotificationSpec] 画成 Notification。
     *
     * ## 样式选择
     *
     * | 条件 | 用什么 |
     * |---|---|
     * | `progress != null` 且 API ≥ 36 | `Notification.ProgressStyle`（Live Updates 的载体） |
     * | `bigText != null` | `BigTextStyle` |
     * | 其余 | 默认（单行） |
     *
     * 为什么不用 `NotificationCompat`：`minSdk = 26`，
     * 平台 `Notification.Builder(context, channelId)` 从 26 就有，
     * 而 `NotificationCompat.ProgressStyle` 需要 androidx.core 1.17（还是 alpha）。
     * 直接用平台 API 少一层封装，也能拿到 ProgressStyle。
     */
    fun build(context: Context, spec: NotificationSpec): Notification {
        val builder = Notification.Builder(context, spec.channel)
            .setSmallIcon(smallIconFor(spec.channel))
            .setContentTitle(spec.title)
            .setContentText(spec.text)
            .setColor(0xFF1D4ED8.toInt())
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(openApp(context, spec.link, spec.noticeId, spec.id))
            .setAutoCancel(!spec.ongoing)
            .setOngoing(spec.ongoing)
            .setOnlyAlertOnce(spec.onlyAlertOnce)

        // 通知本体不带 deleteIntent → 用户划掉就是划掉，不做统计

        applyStyle(context, builder, spec)
        spec.actions.take(3).forEach { action ->
            builder.addAction(
                Notification.Action.Builder(
                    null,
                    action.label,
                    openApp(context, action.link, spec.noticeId, spec.id + action.label.hashCode()),
                ).build(),
            )
        }
        return builder.build()
    }

    private fun applyStyle(
        context: Context,
        builder: Notification.Builder,
        spec: NotificationSpec,
    ) {
        val wantsProgress = spec.progress != null

        if (wantsProgress && Build.VERSION.SDK_INT >= 36) {
            /**
             * `Notification.ProgressStyle`（API 36）。
             *
             * ## 晋升为 Live Update 的条件（缺一不可）
             *   · 样式是 ProgressStyle / BigTextStyle / CallStyle 之一
             *   · `setOngoing(true)`（FLAG_ONGOING_EVENT）
             *   · 设置了 `contentTitle`
             *   · 通道 importance ≠ MIN
             *   · **不能**自定义 contentView / group summary / setColorized
             *   · manifest 声明 `POST_PROMOTED_NOTIFICATIONS`（普通权限，无弹窗）
             *
             * ## 只设 progress 而不走 `setStyledByProgress(false)`
             *
             * 默认 `styledByProgress = true` 时系统会用进度值自己画分段；
             * 而我们只有"过了多少 / 总共多少"这一个线性进度，
             * 所以关掉它、只给一个 0–100 的值，让系统按标准进度条渲染。
             */
            val style = Notification.ProgressStyle()
                .setStyledByProgress(false)
                .setProgress(spec.progress!!.coerceIn(0, 100))

            /**
             * 分段：每段的 `length` 是**相对权重**，系统按比例分配宽度。
             *
             * 传 0 或负数会被系统忽略，这里统一兜底成 1 ——
             * 否则"某一段长度为 0"会让整条进度条的布局出错。
             */
            spec.progressSegments?.takeIf { it.isNotEmpty() }?.forEach { len ->
                style.addProgressSegment(
                    Notification.ProgressStyle.Segment(len.coerceAtLeast(1)),
                )
            }

            /**
             * 注意这两个 setter 在 **`Notification.Builder`** 上，
             * 不在 `ProgressStyle` 上（`javap` 核对过 SDK 37 的 android.jar）。
             * 而且它们是 API 36.1（QPR1）才真正生效 —— 36.0 上系统会忽略。
             */
            // setRequestPromotedOngoing 是 API 36.1（Android 16 QPR1）新增的；
            // 36.0 上该方法不存在，直接调用会 NoSuchMethodError。
            if (Build.VERSION.SDK_INT >= 36 &&
                Build.VERSION.SDK_INT_FULL >= android.os.Build.VERSION_CODES_FULL.BAKLAVA_1
            ) {
                builder.setRequestPromotedOngoing(spec.requestPromoted)
            }
            if (!spec.shortCriticalText.isNullOrBlank()) {
                builder.setShortCriticalText(spec.shortCriticalText.take(12))
            }
            builder.setStyle(style)
            // ProgressStyle 依赖 ongoing 才不会被当作一次性通知
            builder.setOngoing(true)
            return
        }

        // API 26-35 优雅降级：同时渲染原生水平进度条与 BigTextStyle，不丢失签到倒计时进度
        if (wantsProgress) {
            builder.setProgress(100, spec.progress!!.coerceIn(0, 100), false)
        }
        if (!spec.bigText.isNullOrBlank()) {
            builder.setStyle(Notification.BigTextStyle().bigText(spec.bigText))
        }
    }

    /** 将 `LiveUpdateEngine` 计算出的渲染模型直接投递为实时更新通知 */
    fun deliverLiveUpdate(
        context: Context,
        model: LiveUpdateRenderModel,
        onlyAlertOnce: Boolean = true,
    ): Boolean {
        ensureChannels(context)
        return deliver(
            context,
            NotificationSpec(
                id = ID_CHECKIN_LIVE,
                channel = CHANNEL_LIVE,
                title = model.title,
                text = model.text,
                bigText = model.bigText,
                link = model.actions.firstOrNull()?.link ?: "/checkin",
                ongoing = model.requestPromoted,
                onlyAlertOnce = onlyAlertOnce,
                shortCriticalText = model.shortCriticalText,
                requestPromoted = model.requestPromoted,
                progress = model.progress,
                progressSegments = model.segments,
                actions = model.actions,
            ),
        )
    }

    private fun smallIconFor(channel: String): Int = when (channel) {
        CHANNEL_CHECKIN, CHANNEL_LIVE -> R.drawable.ic_stat_checkin
        CHANNEL_SERVICE -> R.drawable.ic_stat_service
        else -> R.drawable.ic_stat_notice
    }

    /**
     * 点通知/按钮要打开的 PendingIntent。
     *
     * `requestCode` 用 **link 的哈希**而不是固定值：不同的 link
     * 必须对应不同的 PendingIntent，否则后建的会把先建的覆盖掉
     * （PendingIntent 按 `(requestCode, intent)` 判定是否同一个）。
     * 这正是一个通知上挂多个按钮时最容易出的错：两个按钮都跳同一个页面。
     */
    private fun openApp(
        context: Context,
        link: String,
        noticeId: Long? = null,
        requestCodeSeed: Int = 0,
    ): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            putExtra(MainActivity.EXTRA_OPEN_PATH, link)
            /**
             * 私有标记：证明这个 Intent 是**我们自己**构造的。
             *
             * MainActivity 是 exported 的，外部 App 能直接 `startActivity`
             * 塞一个 notice_id 进来，用用户身份把通知全标已读。
             * 只有带这个标记的 Intent 才允许触发"点开即已读"。
             */
            putExtra(MainActivity.EXTRA_FROM_SELF, true)
            if (noticeId != null) {
                // 点开即已读：MainActivity 拿到它去调 mark-read
                putExtra(MainActivity.EXTRA_NOTICE_ID, noticeId)
            }
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        return PendingIntent.getActivity(
            context,
            /**
             * requestCode 必须把 link 与通知 id 都揉进去：
             * 同一个 link（都是 `/notices`）配不同 noticeId 时，
             * 若只用 `link.hashCode()`，后建的会把先建的覆盖掉，
             * 于是点哪条通知都只标最早那条已读。
             */
            link.hashCode() * 31 + requestCodeSeed + (noticeId?.hashCode() ?: 0),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
