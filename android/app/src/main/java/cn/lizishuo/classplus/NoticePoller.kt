package cn.lizishuo.classplus

import android.content.Context
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject

/**
 * 通知增量轮询的**唯一实现**。
 *
 * ## 为什么抽出来
 *
 * 这段逻辑原来在 `PollWorker`（WorkManager）和
 * `PresenceForegroundService`（前台服务）里**各写了一遍**，几乎逐字相同。
 * 两份代码意味着改一处忘另一处 —— 事实上它们已经一起带着同一个 bug：
 *
 * ```kotlin
 * if (count > 0 && !AppState.foreground) { showNotice(...) }
 * prefs.edit().putString("notice_cursor", maxId).apply()   // ← 无条件前进
 * ```
 *
 * App 在前台时**不弹通知，但游标照样前进** —— 那条通知就永久丢了。
 * 用户把 App 切到后台后，再也不会收到它。
 *
 * ## 现在的语义
 *
 * | 状态 | 行为 |
 * |---|---|
 * | 首装（游标为 0） | 只取 `maxId` 存下，**不弹历史** |
 * | 前台 | **完全不轮询**，游标不动（网页自己的 unread 角标是权威） |
 * | 后台且有新通知 | 弹一条（多条显示"还有 N-1 条"），游标前进 |
 * | 后台但无新通知 | 游标前进到 `maxId`（清理服务端已删除的 id 造成的空档） |
 *
 * 前台不轮询是刻意的：用户正看着 App，界面里就有未读角标；
 * 此时若弹通知是打扰，若只前进游标又会丢消息。干脆不动 ——
 * 等切到后台，下一次轮询自然会把这段时间的补上。
 *
 * 代价：用户在前台读了通知、随后切到后台，可能收到一条"重复"的通知。
 * 这个取舍比"静默丢消息"好得多。
 */
object NoticePoller {

    private const val PREFS = "cp_app"
    private const val KEY_CURSOR = "notice_cursor"

    /**
     * 前台服务（60 秒）、WorkManager、WS 事件三处会并发轮询。
     * 没有互斥时两路会读到同一个游标、各自投递一次（重复通知），
     * 或旧响应把游标写回较小值。
     */
    private val pollMutex = Mutex()

    /** 一次轮询的结果，供调用方记日志 */
    enum class Result {
        /** 前台，跳过（游标未动） */
        SKIPPED_FOREGROUND,
        /** 首装，只初始化了游标 */
        PRIMED,
        /** 拉取失败（网络/服务端），稍后重试 */
        FAILED,
        /** 有新通知，已投递 */
        DELIVERED,
        /** 没有新通知 */
        UP_TO_DATE,
        /** 没有后台会话，无法轮询 */
        NO_SESSION,
    }

    /**
     * 轮询一次。
     *
     * @return [Result]，调用方可据此决定要不要 `Result.retry()`（WorkManager）
     */
    suspend fun pollOnce(context: Context): Result = pollMutex.withLock {
        /**
         * 前台直接跳过，**不动游标**。
         * 见类注释：动游标会永久丢掉这段时间的通知。
         */
        if (AppState.foreground) return Result.SKIPPED_FOREGROUND

        if (!TokenStore.hasSession()) return Result.NO_SESSION

        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        var since = prefs.getString(KEY_CURSOR, "0") ?: "0"

        // ---- 首装：只取游标，不弹历史 ----
        if (since == "0") {
            val first = ApiClient.pendingNotices(context, "0", 1) ?: return Result.FAILED
            val maxId = first.optJSONObject("cursor")?.optString("maxId", "0") ?: "0"
            prefs.edit().putString(KEY_CURSOR, maxId).apply()
            WorkerLog.add(context, "poll: 首装初始化游标=$maxId")
            return Result.PRIMED
        }

        val json = ApiClient.pendingNotices(context, since, 5) ?: return Result.FAILED
        val cursor = json.optJSONObject("cursor") ?: return Result.FAILED
        val maxId = cursor.optString("maxId", since)
        val count = json.optInt("count", 0)

        if (count > 0) {
            deliver(context, json, count)
            prefs.edit().putString(KEY_CURSOR, maxId).apply()
            return Result.DELIVERED
        }

        // 没有新通知，也把游标推到 maxId —— 服务端可能有已删除 id 造成的空档
        if (maxId != since) prefs.edit().putString(KEY_CURSOR, maxId).apply()
        return Result.UP_TO_DATE
    }

    /**
     * 弹通知。
     *
     * 服务端按 id 倒序给 `items`，所以**最后一条是最新的**；
     * 多条时显示最新那条 + "还有 N-1 条"（沿用旧壳 `PollWorker.kt` 的口径）。
     */
    private fun deliver(context: Context, json: JSONObject, count: Int) {
        val items = json.optJSONArray("items")
        val latest = if (items != null && items.length() > 0) {
            items.optJSONObject(items.length() - 1)
        } else {
            null
        }
        NotifyHelper.showNotice(
            context,
            latest?.optString("title")?.ifBlank { null } ?: "班级有新通知",
            latest?.optString("body") ?: "",
            count,
            // 点开即已读要用它：把到这条为止的都标掉
            latest?.optString("id")?.toLongOrNull(),
        )
        WorkerLog.add(context, "poll: 投递通知 count=$count")
    }

    /**
     * 让游标跳到服务端当前最大 id（不弹通知）。
     *
     * 用途：网页侧把通知都读完了（unread 归零）时调用，
     * 避免用户已经看过的内容在切后台后又弹一遍。
     */
    suspend fun markAllSeen(context: Context) {
        pollMutex.withLock {
            val json = ApiClient.pendingNotices(context, "0", 1) ?: return
            val maxId = json.optJSONObject("cursor")?.optString("maxId", "0") ?: "0"
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().putString(KEY_CURSOR, maxId).apply()
        }
    }
}
