package cn.lizishuo.classplus

import android.app.Notification

/**
 * 通知的「内容」。
 *
 * ## 为什么要把内容和渲染分开
 *
 * 之前的做法是每个通知各写一遍 `NotificationCompat.Builder(...)`
 * 然后一堆 `.setXxx()`。三个通知就是三份渲染代码，
 * 而且"点开去哪"这件事在三个地方各写一次 `openApp(context, "/xx")`。
 *
 * 加 Live Updates 时问题会放大：同一个"签到窗口"在不同系统版本上
 * 要渲染成不同样式（ProgressStyle / 普通常驻），但**内容是一样的**。
 * 如果内容和渲染混在一起，就得写四条几乎重复的构建链。
 *
 * 所以这里只描述"要显示什么"，由 `NotifyHelper.render()` 决定"怎么画"。
 *
 * ## 为什么没有 `priority` 字段
 *
 * `Notification.PRIORITY_*` 与 `Builder.setPriority()` 从 **API 26 起就废弃了**，
 * 优先级改由**通道**决定（`NotificationChannel` 的 importance）。
 * 我们本来就在用四条独立通道，再加一个 priority 只会两边打架：
 * 通道是 LOW、priority 是 HIGH 时到底听谁的，各机型还不一样。
 *
 * 所以"这条通知重要吗"这件事，写在 `channel` 里就够了。
 *
 * ## 字段只用平台 API 能力
 *
 * `minSdk = 26`，`Notification.Builder(context, channelId)` 从 26 起可用，
 * 所以不需要 `NotificationCompat`。少一层封装，也就能直接用平台的
 * `Notification.ProgressStyle`（API 36）。
 */
data class NotificationSpec(
    /** 通知 id。同一个 id 反复 notify 是"原地更新"，不是新增一条 */
    val id: Int,
    val channel: String,
    val title: String,
    val text: String,
    /** 站内相对路径，如 `/checkin`。点通知打开它 */
    val link: String,

    /** 展开后的长文本（有就设 BigTextStyle） */
    val bigText: String? = null,
    /** 常驻：不可滑动清除 */
    val ongoing: Boolean = false,
    /** 只在内容变化时提示音/震动一次，重复更新不吵 */
    val onlyAlertOnce: Boolean = true,

    /**
     * 状态栏 chip 短文案（Live Updates 用）。
     *
     * **必须 ≤ 7 个字符**才能完整显示；放不下就只显示图标。
     * 所以写 `签7min` 而不是"签到还剩7分钟"。
     */
    val shortCriticalText: String? = null,

    /**
     * 请求系统把它晋升为 Live Update（promoted ongoing）。
     *
     * 仅在 API 36.1+ 真正生效；36.0 上系统会忽略。
     * 首次为 true 之后，后续更新也要保持 true，否则会被降级。
     */
    val requestPromoted: Boolean = false,

    /** 进度（0–100）。非 null 时用 ProgressStyle 渲染（API 36+） */
    val progress: Int? = null,

    /**
     * 分段进度条的段长（相对权重，会被归一化）。
     *
     * 用途：把一条连续进度条切成有意义的块 ——
     * 上课时按"第几节"切，签到窗口按"正常段 / 迟到段"切。
     * 用户能一眼看出"我现在卡在哪一段"，而不是只知道百分比。
     *
     * null / 空 = 不画分段（保持原来的连续进度条）。
     */
    val progressSegments: List<Int>? = null,

    /** 操作按钮（最多 3 个） */
    val actions: List<NotificationAction> = emptyList(),

    /**
     * 这条通知对应的通知 id（业务表的 id）。
     *
     * 用途：用户点开时把它（及更早的）标为已读 —— 见 `MainActivity` 的
     * `markNoticeReadIfNeeded()`。非通知类（服务常驻、更新提示）留 null。
     */
    val noticeId: Long? = null,
)

/** 通知上的一个按钮 */
data class NotificationAction(
    val label: String,
    /** 站内相对路径 */
    val link: String,
)
