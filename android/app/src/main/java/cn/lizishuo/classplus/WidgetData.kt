package cn.lizishuo.classplus

import android.content.Context
import androidx.glance.appwidget.updateAll
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

/**
 * 小组件的**数据快照**。
 *
 * ## 为什么要有这一层
 *
 * `GlanceAppWidget` 的 `provideGlance` 每次刷新都会重跑，但它只该读本地数据 ——
 * 桌面小组件的渲染是异步且有时限的，在里面拉接口会被系统掐掉。
 *
 * 数据流是单向的：
 * ```
 * PresenceForegroundService（每分钟）
 *   → 拉 /checkin/todo + /timetable/today
 *   → 写 SharedPreferences（一个扁平 JSON，约 400 字节）
 *   → CheckinXxxGlanceWidget().updateAll()
 * provideGlance()
 *   → 读 SharedPreferences → Composable
 * ```
 *
 * ## 2026-12-10 的数据契约重写
 *
 * 旧快照有 18 个字段，是按「一个组件塞尽量多东西」设计的：标题、时间区间、
 * 节次、教室、概览行、课程文本行 + 高亮下标、状态胶囊、两套 tone、
 * 进度、语境行、标签……两个组件共用同一份，于是必须靠**可见性矩阵**
 * 决定谁显示什么。
 *
 * 设计稿把两个组件拆成两种产品（2×2 是按钮、4×2 是表）之后，
 * 共用字段的假设就不成立了。现在快照只装**渲染真正需要的东西**：
 *
 *   2×2（6 个字段）  focusValue / focusUnit / smallNote / smallTone / actionLabel / actionLink
 *   4×2（3 个 + 行） dayRows[] / dayTailText / dayTailTone / dayStatText
 *
 * ## 所有文案都是成品
 *
 * 长度上限在这里一次性裁掉，渲染侧只做 `maxLines = 1` 兜底，不做字符串处理。
 *
 * 旧版是在渲染代码里补救：`courseNameOf()` 去日期前缀、`shortLocation()`
 * 去校区、注释里写「实测会被省略号吃掉」。那是**把约束写在渲染里** ——
 * 越补救越容易出现「同一个状态在通知里和在桌面上说法不同」。
 *
 * 上限（见设计稿 §3）：
 *   · `focusValue`  ≤ 5 字符      · `focusUnit`   ≤ 2 汉字
 *   · `smallNote`   ≤ 7 汉字      · `actionLabel` ≤ 4 汉字
 *   · 课程名        ≤ 10 汉字     · 行尾动作词   ≤ 2 汉字
 *   · `dayTailText` ≤ 9 汉字      · `dayStatText` ≤ 10 汉字
 */
object WidgetData {

    private const val PREFS = "cp_app"
    private const val KEY = "widget_snapshot"

    /**
     * 4×2 的一行课程。
     *
     * 全部字段都是**成品文案**，渲染侧不做裁剪。
     * 「下一节」不再是需要下标去索引的属性，而是这一行自带的 [state]。
     */
    data class DayRow(
        /** 「19:00」≤ 5 字符 */
        val time: String,
        /** 课程名或签到场次名，已去日期前缀、已截到 10 汉字 */
        val name: String,
        /**
         * `course` 或 `checkin`。
         *
         * 签到和课程**不是一一对应**的：课表里的「计算机科学导论B」可能根本没有
         * 签到活动；而「高等数学Ⅰ测试」「晚自习」「叫姐姐」这类活动在课表里
         * 找不到对应课程。所以两种东西单独成行，只在名字与时间都对得上时合并。
         */
        val kind: String,
        /** `done` / `ongoing` / `next` / `later` —— 决定色标与字重 */
        val state: String,
        /** 行尾动作词（签到/迟到/签退/已签/未签），非焦点行为空串 */
        val actionWord: String = "",
        /** 动作词语义：`action` / `late` / `done` / `idle` —— 决定颜色 */
        val actionTone: String = "idle",
        /**
         * 签到场次的详细信息（截止时刻 / 还剩多久 / 已签时刻）。
         * 空串表示这是一条纯课程行，只画单行。
         */
        val detail: String = "",
        /**
         * 行首标签，单字。目前只有两种：
         *   · 带签到的行 →「签」（把签到和课程在同一时间轴上区分开）
         *   · 纯课程行   → 空串（不画）
         *
         * 做成标签而不是改颜色：颜色已经在表达「现在 / 已过去」，
         * 再让它兼职区分类型，一个颜色就要回答两个问题。
         */
        val tag: String = "",
        /** 这一行点了去哪 */
        val link: String = "/timetable",
    )

    /**
     * 一次快照。字段见类注释里的两栏清单。
     *
     * 注意**没有** `progress` —— 设计稿 §1.9 论证过：进度条画的是
     * 「整场课的进度」，而用户问的是「还有多久要动手」，两个量没有因果关系
     * （上课第 5 分钟课进度 3%，而迟到窗口只剩 10 分钟）。
     * 它在回答一个没人问的问题，而且答案会误导。
     */
    data class Snapshot(
        /** 2×2 主数字：服务端算好的「现在最有价值的那个数」 */
        val focusValue: String,
        /** 2×2 计量单位，≤ 2 汉字；时刻类为串 */
        val focusUnit: String,
        /** 2×2 语境句，≤ 7 汉字宽 */
        val smallNote: String,
        /** 三态：action / done / idle */
        val smallTone: String,
        /** 动作块文案，≤ 4 汉字 */
        val actionLabel: String,
        /** 整卡点击目标 */
        val actionLink: String,
        /**
         * 4×2 顶部日期头：`12月10日 周三 · 今日 2 节`。
         *
         * 之前没有任何「今天是哪天」的锚点 —— 卡片孤零零几行，
         * 既不像一张日程，也占不满高度。
         */
        val headerText: String,
        /**
         * 4×2 的焦点场次（最该看的那一场签到）。
         *
         * 层级靠它：焦点用 15sp 独占一块，课程清单 11sp，头与详情 10sp。
         * 挑法见 `pickFocus`：可签退 > 可签到 > 已签到 > 未开始 > 已结束。
         */
        val focusRow: DayRow?,
        /** 4×2 今日时间轴（课程与签到混排；含焦点那条，渲染时去重） */
        val dayRows: List<DayRow>,
        /** 4×2 顶部通知条：待读或置顶通知的标题，≤ 14 汉字；空串表示不画 */
        val banner: String,
        /** 未读通知数，0 表示不显示 */
        val unreadCount: Int,
        /** 4×2 底部统计：「今日 3 节 · 待签 1」≤ 10 汉字 */
        val dayStatText: String,
    )

    suspend fun refresh(context: Context) {
        val snapshot = build(context) ?: return
        write(context, snapshot)
        updateWidgets(context)
    }

    /** 读快照。没有就返回 null，渲染占位文案 */
    fun read(context: Context): Snapshot? {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY, null) ?: return null
        return try {
            val json = JSONObject(raw)
            Snapshot(
                focusValue = json.optString("focusValue"),
                focusUnit = json.optString("focusUnit"),
                smallNote = json.optString("smallNote"),
                smallTone = json.optString("smallTone").ifBlank { "idle" },
                actionLabel = json.optString("actionLabel"),
                actionLink = json.optString("actionLink").ifBlank { "/checkin" },
                headerText = json.optString("headerText"),
                focusRow = json.optJSONObject("focusRow")?.let { readRow(it) },
                dayRows = readRows(json.optJSONArray("dayRows")),
                banner = json.optString("banner"),
                unreadCount = json.optInt("unreadCount", 0),
                dayStatText = json.optString("dayStatText"),
            )
        } catch (e: Exception) {
            null
        }
    }

    private fun readRow(o: JSONObject): DayRow = DayRow(
        time = o.optString("time"),
        name = o.optString("name"),
        kind = o.optString("kind").ifBlank { "course" },
        state = o.optString("state").ifBlank { "later" },
        actionWord = o.optString("actionWord"),
        actionTone = o.optString("actionTone").ifBlank { "idle" },
        detail = o.optString("detail"),
        tag = o.optString("tag"),
        link = o.optString("link").ifBlank { "/timetable" },
    )

    private fun readRows(arr: JSONArray?): List<DayRow> =
        arr?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it)?.let(::readRow) } }
            ?: emptyList()

    private fun writeRows(arr: JSONArray, rows: List<DayRow>) {
        rows.forEach { row ->
            arr.put(
                JSONObject()
                    .put("time", row.time)
                    .put("name", row.name)
                    .put("kind", row.kind)
                    .put("state", row.state)
                    .put("actionWord", row.actionWord)
                    .put("actionTone", row.actionTone)
                    .put("detail", row.detail)
                    .put("tag", row.tag)
                    .put("link", row.link),
            )
        }
    }

    private fun write(context: Context, s: Snapshot) {
        val json = JSONObject()
            .put("focusValue", s.focusValue)
            .put("focusUnit", s.focusUnit)
            .put("smallNote", s.smallNote)
            .put("smallTone", s.smallTone)
            .put("actionLabel", s.actionLabel)
            .put("actionLink", s.actionLink)
            .put("headerText", s.headerText)
            .put("focusRow", s.focusRow?.let { r ->
                JSONArray().also { writeRows(it, listOf(r)) }.optJSONObject(0) ?: JSONObject.NULL
            } ?: JSONObject.NULL)
            .put("dayRows", JSONArray().also { writeRows(it, s.dayRows) })
            .put("banner", s.banner)
            .put("unreadCount", s.unreadCount)
            .put("dayStatText", s.dayStatText)
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putString(KEY, json.toString()).apply()
    }

    /**
     * 通知桌面重绘。
     *
     * 两款组件共用同一份快照，必须一并刷新 —— 只刷一个会出现
     * 「大组件更新了、小卡片还停在 10 分钟前」。
     *
     * Glance **不走** `AppWidgetManager.updateAppWidget`：它自己维护每个 id 的
     * composition，只有 `updateAll()` 会重新执行 `provideGlance`。
     */
    suspend fun updateWidgets(context: Context) {
        try {
            CheckinLargeGlanceWidget().updateAll(context)
            CheckinSmallGlanceWidget().updateAll(context)
        } catch (e: Exception) {
            WorkerLog.add(context, "widget(glance): 刷新失败 ${e.message}")
        }
    }

    /**
     * 组装快照。
     *
     * 两个数据源各管一半：课表给「今天有什么」，签到给「该做什么」。
     * 课表缺失不是错误（今天可能没课），签到仍要显示。
     */
    private suspend fun build(context: Context): Snapshot? {
        val todo = ApiClient.getJson(context, "/api/checkin/todo")
        val today = ApiClient.getJson(context, "/api/timetable/today")

        // 两个都拿不到（未登录 / 无网）→ 不覆盖已有快照，别把好内容刷成占位
        if (todo == null && today == null) return null

        val checkin = CheckinNotifier.summarize(todo)
        val courses = today?.optJSONArray("courses")
        val nextId = today?.optJSONObject("next")?.optString("id")

        val (banner, unreadCount) = noticeBanner(context)
        /* 顶部有通知条时，时间轴少一条的高度 */
        /*
          数据层只备料，**不按高度裁行**。
          卡片实际高度只有渲染层知道（`getAppWidgetSizes`），
          在这里按 140dp 裁会让高卡片白白空着 —— 用户已经明确说"空间很足"。
        */
        val rows = buildDayRows(courses, nextId, todo)
        val statText = buildDayStat(courses, todo, unreadCount)

        return Snapshot(
            headerText = headerOf(courses),
            focusRow = pickFocus(rows),
            focusValue = clipHalf(checkin?.focusValue.orEmpty(), FOCUS_VALUE_MAX),
            focusUnit = clipHanzi(checkin?.focusUnit.orEmpty(), FOCUS_UNIT_MAX),
            smallNote = clipHanzi(
                checkin?.smallNote.orEmpty().ifBlank {
                    context.getString(R.string.widget_small_note_placeholder)
                },
                NOTE_MAX,
            ),
            smallTone = checkin?.smallTone ?: "idle",
            actionLabel = clipHanzi(checkin?.actionLabel.orEmpty(), LABEL_MAX),
            actionLink = checkin?.actionLink ?: "/checkin",
            dayRows = rows,
            banner = banner,
            unreadCount = unreadCount,
            dayStatText = statText,
        )
    }

    /* ------------------------------------------------------------------ 4×2 */

    /**
     * 今日时刻表（最多 3 行）。
     *
     * 行状态从课表自己的 `state` 与 `next.id` 推出，不再需要 `dayFeatureIndex`：
     * 「下一节」是**每一行自带的属性**，不是「三行里第几行」。
     *
     * 行尾动作词只给 `ongoing` / `next` 两行 —— 三行都标等于都没标。
     */
    /**
     * 4×2 的时间轴：**课程与签到混排**，按开始时刻排序。
     *
     * ## 为什么不能把签到状态挂在课程行上
     *
     * 旧实现假设「一场签到 = 一节课」，于是把 `smallTone` 直接画在
     * `ongoing` / `next` 那一行。真实数据里这个假设是错的：
     *
     *   · `12-09 大学英语Ⅰ` 09:55 有两条活动（id 190 / 194）→ 重复；
     *   · `12-09 高等数学Ⅰ测试` 20:40 在课表里没有对应课程 → 挂不上去；
     *   · `12-08 晚自习` 19:00 课表里也没有；
     *   · 反过来，课表里的 `计算机科学导论B` 那天没有任何签到活动 →
     *     却因为「下一节」被挂上了别人的签到状态。
     *
     * 所以两种东西**各自成行**，只在「名字规范化后相同 且 开始时刻相差
     * ≤15 分钟」时合并，合并后仍各自保留自己的动作词与详情行。
     *
     * ## 重复合并
     *
     * 同名同刻的活动（190/194、188/189）合成一行，优先保留可执行的那条。
     */
    private fun buildDayRows(
        courses: JSONArray?,
        nextId: String?,
        todo: JSONObject?,
    ): List<DayRow> {
        val entries = mutableListOf<Entry>()

        // ---- 课程条目（课表）----
        if (courses != null) {
            for (i in 0 until courses.length()) {
                val c = courses.optJSONObject(i) ?: continue
                if (c.optBoolean("cancelled")) continue
                val name = c.optString("name").ifBlank { continue }
                val startText = c.optString("timeText").substringBefore('-').trim()
                entries += Entry(
                    startMs = startMsOfToday(startText),
                    /* 课程自己就带区间：`19:00-21:25` → `19:00–21:25` */
                    time = rangeOfText(c.optString("timeText")),
                    name = courseNameOf(name),
                    kind = "course",
                    /*
                      课程的详情行：教室 · 老师。
                      设计稿最初砍掉了它（理由：不改变"要不要上课"的答案），
                      但真机上卡片比 140dp 高得多，空出来的地方足够放一行，
                      而"在哪上、谁上"正是学生下课前后要找的信息。
                    */
                    detail = listOf(
                        schoolOf(c.optString("location")),
                        c.optString("teacher"),
                    ).filter { it.isNotBlank() }.joinToString(" · "),
                    state = when {
                        c.optString("state") == "ongoing" -> "ongoing"
                        c.optString("state") == "done" -> "done"
                        c.optString("id") == nextId -> "next"
                        else -> "later"
                    },
                )
            }
        }

        // ---- 签到条目（活动）----
        Session.merge(sessionsOf(todo)).forEach { s ->
            entries += Entry(
                startMs = s.startMs,
                type = s.type,
                time = rangeOf(s.startIso, s.endIso),
                name = s.name,
                kind = "checkin",
                state = when {
                    s.action != "none" -> "ongoing"
                    s.signedIn -> "done"
                    else -> "later"
                },
                actionWord = s.actionWord,
                actionTone = s.actionTone,
                detail = s.detail,
                tag = TAG_CHECKIN,
                link = "/checkin",
            )
        }

        // ---- 合并：同名 + 时间相近 → 归成一条课程行，但保留签到详情 ----
        val merged = mutableListOf<Entry>()
        for (e in entries.sortedBy { it.startMs }) {
            if (e.kind == "checkin") {
                val host = merged.firstOrNull {
                    /*
                      只有 `type == "course"` 的活动才允许和课表合并。
                      自习（晚自习）和活动（叫姐姐、临时班会）即使碰巧同名，
                      也不是同一节课 —— 后端早就把类型记下来了，不用靠名字猜。
                    */
                    it.kind == "course" &&
                        e.type == "course" &&
                        normName(it.name) == normName(e.name) &&
                        it.startMs > 0 && e.startMs > 0 &&
                        kotlin.math.abs(it.startMs - e.startMs) <= MERGE_WINDOW_MS
                }
                if (host != null) {
                    /*
                      合并后这一行算课程（时间与名字来自课表），但把签到的
                      动作词和详情带上来 —— 信息不丢，只是不再单独占一行。
                    */
                    merged[merged.indexOf(host)] = host.copy(
                        actionWord = e.actionWord,
                        actionTone = e.actionTone,
                        detail = e.detail,
                        tag = TAG_CHECKIN,
                        /*
                          合并后 kind 必须是 `checkin`，不能留 `course`。

                          留 `course` 会让 `pickFocus`（按 kind 过滤）找不到它，
                          于是焦点块永远是空 —— 真机截图里"高等数学Ⅰ"就退化成了
                          一条普通列表行，17sp 的大字号一次都没出现过。
                          这条行确实同时是课和签到，但对渲染而言它带签到，
                          该按签到处理。
                        */
                        kind = "checkin",
                        state = if (host.state == "later") e.state else host.state,
                        link = "/checkin",
                    )
                    continue
                }
            }
            merged += e
        }

        /* 备料上限：6 条。再多也不会出现在任何一档里 */
        val out = mutableListOf<DayRow>()
        for (e in merged.take(ROWS_PREPARED_MAX)) {
            out += DayRow(
                time = clipHalf(e.time, TIME_MAX),
                name = clipHanzi(e.name, NAME_MAX),
                kind = e.kind,
                state = e.state,
                actionWord = clipHanzi(e.actionWord, ACTION_WORD_MAX),
                actionTone = e.actionTone,
                detail = clipHanzi(e.detail, DETAIL_MAX),
                tag = e.tag,
                link = e.link.ifBlank { "/timetable" },
            )
        }
        /* 未用到的"现在还没到"的信息不再单独出尾部行，避免又占一条高度 */
        return out
    }

    /** 时间轴内部的工作条目（比对 DayRow 多一个排序用的毫秒） */
    private data class Entry(
        val startMs: Long,
        /** 只有签到条目有值；课程条目是空串 */
        val type: String = "",
        val time: String,
        val name: String,
        val kind: String,
        val state: String,
        val actionWord: String = "",
        val actionTone: String = "idle",
        val detail: String = "",
        val tag: String = "",
        val link: String = "/timetable",
    )

    /** 一签到场次：渲染所需的全部成品文案 */
    private data class Session(
        /** 活动类型：course / selfstudy / event —— 决定能不能和课表合并 */
        val type: String,
        val startIso: String,
        val endIso: String,
        val startMs: Long,
        val name: String,
        val action: String,
        val signedIn: Boolean,
        val actionWord: String,
        val actionTone: String,
        val detail: String,
    ) {
        companion object {
            /**
             * 同名同刻的场次合并成一条。
             *
             * 真实重复：`12-09 大学英语Ⅰ` 有 id 190 与 194、
             * `12-08 晚自习` 有 188 与 189。不合并的话时间轴上会出现两个
             * 一模一样的时间 + 名字，用户会以为是两个不同的任务。
             *
             * 合并口径：**优先保留可执行的**（`action != none`），
             * 否则保留第一条 —— 两条都不可执行时它们对用户等价。
             */
            fun merge(list: List<Session>): List<Session> {
                val byKey = LinkedHashMap<String, Session>()
                for (s in list) {
                    val key = normName(s.name) + "|" + (s.startMs / 60_000)
                    val old = byKey[key]
                    if (old == null) {
                        byKey[key] = s
                    } else if (old.action == "none" && s.action != "none") {
                        byKey[key] = s
                    }
                }
                return byKey.values.toList()
            }
        }
    }

    /**
     * 从 `todo.items` 解析出每个签到场次。
     *
     * 只保留会出现在「今天时间轴」上的：`before` / `checkin` / `late` /
     * `checkout` / `ended` 都算 —— `ended` 也要，否则一天结束前
     * 已完成的场次会从卡上消失，用户看不出今天到底签了几场。
     */
    private fun sessionsOf(todo: JSONObject?): List<Session> {
        val items = todo?.optJSONArray("items") ?: return emptyList()
        val now = System.currentTimeMillis()
        val out = mutableListOf<Session>()
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val title = item.optString("title").ifBlank { continue }
            val w = item.optJSONObject("windows")
            val startIso = w?.optString("startAt").orEmpty()
                .ifBlank { w?.optString("openFrom").orEmpty() }
            val startMs = startMsOf(startIso)
            if (startMs <= 0L) continue

            val action = item.optString("action").ifBlank { "none" }
            val myIn = item.optJSONObject("myCheckin")
            val myOut = item.optJSONObject("myCheckout")
            val phase = item.optString("phase")

            out += Session(
                type = item.optString("type").ifBlank { "course" },
                startIso = startIso,
                endIso = w?.optString("endAt").orEmpty(),
                startMs = startMs,
                name = courseNameOf(title),
                action = action,
                signedIn = myIn != null,
                actionWord = when {
                    action == "checkout" -> "签退"
                    action == "checkin" -> if (phase == "late") "迟到" else "签到"
                    myOut != null -> "已签退"
                    myIn != null -> "已签"
                    phase == "checkout" || phase == "ended" -> "未签"
                    else -> ""
                },
                actionTone = when {
                    action == "checkout" -> "action"
                    action == "checkin" -> if (phase == "late") "late" else "action"
                    myIn != null -> "done"
                    phase == "checkout" || phase == "ended" -> "late"
                    else -> "idle"
                },
                detail = detailOf(item, w, action, phase, myIn, myOut, now),
            )
        }
        return out
    }

    /**
     * 该场签到的详细信息 —— 一行 10sp，≤ 14 汉字。
     *
     * 这是用户明确要的：「签到也要展示该场签到的详细信息」。
     * 取的是**这一刻最有用的一句话**：
     *
     * | 情况 | 文案 |
     * |---|---|
     * | 可签到 | `还剩 12 分 · 截止 20:15` |
     * | 迟到中 | `已迟到 · 截止 21:10` |
     * | 可签退 | `21:10 后可签退` |
     * | 已签到（要签退） | `已签到 19:02 · 21:10 可签退` |
     * | 已签到（不签退） | `已签到 19:02` |
     * | 未开始 | `19:45 开签` |
     * | 已结束未签 | `签到已截止` |
     */
    private fun detailOf(
        item: JSONObject,
        w: JSONObject?,
        action: String,
        phase: String,
        myIn: JSONObject?,
        myOut: JSONObject?,
        now: Long,
    ): String {
        val checkinUntil = clockOf(w?.optString("checkinUntil").orEmpty())
        val checkoutEnd = clockOf(w?.optString("checkoutEnd").orEmpty())
        val openFrom = clockOf(w?.optString("openFrom").orEmpty())
        val lateUntil = clockOf(w?.optString("lateUntil").orEmpty())
        val endAt = clockOf(w?.optString("endAt").orEmpty())
        val allowCheckout = item.optBoolean("allowCheckout", false)

        val inClock = clockOf(myIn?.optString("checkedAt").orEmpty())
        val outClock = clockOf(myOut?.optString("checkedAt").orEmpty())

        if (action == "checkout") {
            return listOfNotNull("可签退", checkoutEnd?.let { "截止 $it" }).joinToString(" · ")
        }
        if (action == "checkin") {
            val left = minutesLeft(
                now,
                startMsOf(w?.optString("checkinUntil").orEmpty()),
            )
            return when {
                phase == "late" -> listOfNotNull("已迟到", checkinUntil?.let { "截止 $it" })
                    .joinToString(" · ")
                left != null -> listOfNotNull("还剩 $left 分", checkinUntil?.let { "截止 $it" })
                    .joinToString(" · ")
                else -> listOfNotNull("可签到", checkinUntil?.let { "截止 $it" }).joinToString(" · ")
            }
        }
        if (myOut != null) {
            return listOfNotNull("已签退", outClock).joinToString(" ")
        }
        if (myIn != null) {
            return listOfNotNull(
                if (inClock != null) "已签到 $inClock" else "已签到",
                if (allowCheckout && lateUntil != null) "$lateUntil 可签退" else null,
            ).joinToString(" · ")
        }
        if (phase == "before") return openFrom?.let { "$it 开签" } ?: "还没到签到时间"
        if (phase == "checkout" || phase == "ended") {
            return listOfNotNull("签到已截止", endAt?.let { "本场 ${it} 结束" })
                .joinToString(" · ")
        }
        return ""
    }

    /** 从现在到 `untilMs` 还剩几分钟；不到一分钟按 1 分显示，已经过点返回 null */
    private fun minutesLeft(now: Long, untilMs: Long): Int? {
        if (untilMs <= 0L) return null
        val diff = untilMs - now
        if (diff <= 0L) return null
        return kotlin.math.max(1, (diff / 60_000L).toInt())
    }

    /** 日程条目里「今天几点」的毫秒值（用于排序与合并窗口） */
    private fun startMsOf(iso: String): Long = try {
        Instant.parse(iso).toEpochMilli()
    } catch (e: Exception) {
        0L
    }

    /** 课表只给 `HH:mm`，按今天拼成毫秒 */
    private fun startMsOfToday(hhmm: String): Long = try {
        val parts = hhmm.split(":")
        val h = parts[0].toInt()
        val m = parts.getOrNull(1)?.toIntOrNull() ?: 0
        // 课程时间按学校时区解释，设备不在 +08 时也能和签到活动的 ISO 时刻对齐
        val now = java.time.ZonedDateTime.now(ZoneId.of("Asia/Shanghai"))
        now.toLocalDate().atTime(h, m).atZone(now.zone).toInstant().toEpochMilli()
    } catch (e: Exception) {
        0L
    }

    /** 名字比对用：去日期前缀、去空白，全角半角不处理（课程名本来都是中文） */
    /**
     * 教室名去掉校区前缀：`阳光校区 YG03-207` → `YG03-207`。
     *
     * 详情行只有 14 个汉字宽，"阳光校区"四个字挤掉的是教室号。
     */
    private fun schoolOf(raw: String): String {
        if (raw.isBlank()) return ""
        return raw.replace("阳光校区", "").replace("南湖校区", "").trim().ifBlank { raw }
    }

    private fun normName(raw: String): String = courseNameOf(raw).replace(" ", "").trim()

    /**
     * 底部统计：「今日 3 节 · 待签 1」。
     *
     * 「待签」只数**可执行**的场次（合并后），不是数活动条数 ——
     * 否则 190/194 这种重复会算成 2。
     */
    private fun buildDayStat(courses: JSONArray?, todo: JSONObject?, unread: Int): String {
        val count = if (courses == null) {
            0
        } else {
            (0 until courses.length()).count {
                val c = courses.optJSONObject(it)
                c != null && !c.optBoolean("cancelled") && c.optString("name").isNotBlank()
            }
        }
        /*
          底部统计不再重复"今日 N 节"—— 那句话已经进了顶部日期头。
          这里只补头部没有的：签到场次与待办数。
        */
        val sessions = Session.merge(sessionsOf(todo))
        val pending = sessions.count { it.action != "none" }
        val signed = sessions.count { it.signedIn }
        val parts = mutableListOf<String>()
        if (pending > 0) parts += "待签 $pending"
        if (signed > 0) parts += "已签 $signed"
        if (parts.isEmpty() && sessions.isNotEmpty()) parts += "签到 ${sessions.size} 场"
        if (count > 0 && parts.isEmpty()) parts += "今日 $count 节"
        if (unread > 0) parts += "未读 $unread"
        return clipHanzi(parts.joinToString(" · "), STAT_MAX)
    }


    private fun clipHanzi(text: String, max: Int): String {
        if (text.isEmpty() || max <= 0) return text
        if (text.length <= max) return text
        return text.take(max - 1) + "…"
    }

    /** 按字符数裁剪（时刻、分钟数这类半角串） */
    private fun clipHalf(text: String, max: Int): String {
        if (text.isEmpty() || max <= 0) return text
        return if (text.length <= max) text else text.take(max - 1) + "…"
    }

    /** ISO 时刻 → `HH:mm`；解析失败返回 null（宁可不显示也不显示错的） */
    private fun clockOf(iso: String): String? = try {
        Instant.parse(iso).atZone(ZoneId.systemDefault())
            .let { "%02d:%02d".format(it.hour, it.minute) }
    } catch (e: Exception) {
        null
    }

    /**
     * 课程名去掉日期前缀。
     *
     * 服务端下发的是 `12-09 高等数学Ⅰ`，前缀在 4×2 的 10 汉字预算里
     * 会吃掉 5 个字。这是**数据清洗**不是显示裁剪，所以留在数据层。
     */
    private fun courseNameOf(raw: String): String {
        if (raw.isBlank()) return raw
        val m = Regex("^\\d{2}-\\d{2}\\s+").find(raw)
        return if (m != null) raw.substring(m.value.length) else raw
    }

    /**
     * 顶部日期头：`12月10日 周三 · 今日 2 节`。
     *
     * 卡片上原来没有任何"今天是哪天"的锚点 —— 只有几行时间与课名，
     * 不像日程，也占不满高度。
     */
    private fun headerOf(courses: JSONArray?): String {
        val now = java.time.ZonedDateTime.now()
        val week = when (now.dayOfWeek.value) {
            1 -> "周一"; 2 -> "周二"; 3 -> "周三"; 4 -> "周四"
            5 -> "周五"; 6 -> "周六"; else -> "周日"
        }
        val count = if (courses == null) {
            0
        } else {
            (0 until courses.length()).count {
                val c = courses.optJSONObject(it)
                c != null && !c.optBoolean("cancelled") && c.optString("name").isNotBlank()
            }
        }
        val parts = mutableListOf<String>()
        parts += "${now.monthValue}月${now.dayOfMonth}日 $week"
        if (count > 0) parts += "今日 $count 节"
        return clipHanzi(parts.joinToString(" · "), HEADER_MAX)
    }

    /**
     * 焦点场次：最该看的那一场签到。
     *
     * 排序依据是「用户此刻最可能想做什么」，不是时间先后：
     *   可签退(0) > 可签到(1) > 已签到(2) > 未开始(3) > 已结束(4)
     *
     * 同档内取离现在最近的一场（`|now − start|` 最小）。
     */
    private fun pickFocus(rows: List<DayRow>): DayRow? {
        val now = System.currentTimeMillis()
        fun rank(r: DayRow): Int = when {
            r.kind != "checkin" -> 9
            r.actionTone == "action" && r.actionWord == "签退" -> 0
            r.actionWord == "签到" || r.actionWord == "迟到" -> 1
            r.actionTone == "done" -> 2
            r.actionTone == "late" -> 4
            else -> 3
        }
        return rows.filter { it.kind == "checkin" }
            .minWithOrNull(
                compareBy<DayRow> { rank(it) }.thenBy {
                    kotlin.math.abs(startMsOfToday(it.time.substringBefore("–")) - now)
                },
            )
    }

    /* ------------------------------------------------------------ 时间与通知 */

    /**
     * 课表给的 `19:00-21:25` → `19:00–21:25`。
     *
     * 只换成 en dash：半角连字符在 10sp 下几乎看不见，学生读成
     * 「19:00 21:25」两个孤立时刻。区间必须一眼看出是区间。
     */
    private fun rangeOfText(raw: String): String {
        val t = raw.trim()
        if (t.isBlank()) return ""
        return t.replaceFirst("-", "–")
    }

    /** 两个 ISO 时刻 → `19:00–21:25`；任一端解析失败就退化成单点 */
    private fun rangeOf(startIso: String, endIso: String): String {
        val a = clockOf(startIso)
        val b = clockOf(endIso)
        return when {
            a != null && b != null -> "$a–$b"
            a != null -> a
            else -> ""
        }
    }

    /**
     * 顶部通知条。
     *
     * ## 为什么放在最上面
     *
     * 「今天还剩什么」这张卡的第一眼应该是**有没有事需要我知道**，
     * 而不是几点有课。通知是打断性的信息，位置必须在时间轴之上。
     *
     * ## 只显示一条，且只在「真的需要看」时显示
     *
     * 服务端列表本身就是置顶优先 + 发布时间倒序，取第 1 条即可。
     * 判据是 **未读 或 置顶** —— 已读且未置顶的通知不该长期占着一行高度，
     * 那会把时间轴挤掉一条。
     *
     * ## 班级从哪来
     *
     * 这个接口要 `classCode`，而小组件的其它接口都不需要（服务端按工作区兜底）。
     * 所以从 `/auth/me` 的 `workspaces` 里取第一个班级工作区并缓存 ——
     * 每分钟刷新只多一次请求，不会每拍都查一次 me。
     */
    private suspend fun noticeBanner(context: Context): Pair<String, Int> {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        var code = prefs.getString(KEY_CLASS, null)

        /*
          不再永久缓存「第一个班级」：用户切换班级/加入新班后缓存的 slug 会一直过期。
          每次刷新都用 /auth/me 重新选当前列表里的第一个班级；仅在网络失败时退回缓存。
        */
        val me = ApiClient.getJson(context, "/api/auth/me")
        if (me != null) {
            val workspaces = me.optJSONArray("workspaces")
            val all = (0 until (workspaces?.length() ?: 0)).mapNotNull { workspaces?.optJSONObject(it) }
            /* 优先班级工作区（role 以 class 开头），没有就取第一个 */
            val fresh = (
                all.firstOrNull { it.optString("role").startsWith("class") }
                    ?: all.firstOrNull()
                )?.optString("slug")?.ifBlank { null }
            if (!fresh.isNullOrBlank()) {
                code = fresh
                prefs.edit().putString(KEY_CLASS, code).apply()
            } else if (workspaces != null && workspaces.length() == 0) {
                // 账号已没有可见工作区：清掉旧缓存
                code = null
                prefs.edit().remove(KEY_CLASS).apply()
            }
        }
        if (code.isNullOrBlank()) return "" to 0
        val encoded = java.net.URLEncoder.encode(code, "UTF-8")

        val unreadJson = ApiClient.getJson(
            context,
            "/api/notices/unread-count?classCode=$encoded",
        )
        val unreadCount = unreadJson?.optInt("count", 0) ?: 0

        val list = ApiClient.getJson(context, "/api/notices?size=1&classCode=$encoded") ?: return "" to unreadCount
        val item = list.optJSONArray("items")?.optJSONObject(0) ?: return "" to unreadCount

        val unread = !item.optBoolean("isRead", true)
        val pinned = item.optBoolean("pinned", false)
        if (!unread && !pinned) return "" to unreadCount
        return clipHanzi(item.optString("title"), BANNER_MAX) to unreadCount
    }

    /* ------------------------------------------------------------ 长度上限 */

    private const val FOCUS_VALUE_MAX = 5
    private const val FOCUS_UNIT_MAX = 2
    private const val NOTE_MAX = 7
    private const val LABEL_MAX = 4
    /**
     * 课程名上限。
     *
     * **不再按 250dp 的保守宽度硬裁。** 真机截图暴露出两个事实：
     *   1. 卡片实际比声明的 250dp 宽得多，按 7 字裁出来的
     *      `C语言程序设…` 右边还空着一大片；
     *   2. 名字该由**渲染层**按实际宽度截断（`maxLines = 1` + 弹性宽度），
     *      那才是它真实的约束。
     *
     * 这里只留一个 24 的上限，用来兜住 JSON 体积和异常长的名字，
     * 正常课程名（≤ 12 字）一个都不会被砍。
     */
    private const val NAME_MAX = 24
    private const val ACTION_WORD_MAX = 2

    /**
     * 底部左段 / 右段的上限，与 [CheckinLargeGlanceWidget] 的
     * `TAIL_HEIGHT_DP` 那一行共用同一份宽度预算（222dp）。
     */
    private const val STAT_MAX = 22
    /**
     * 详情行上限。
     *
     * 详情独占一行（不是和别的字挤在一起），行宽约 200dp、10sp，
     * 能放下 20 个汉字。14 会把 `YG崇真楼-A-2023 4楼` 裁成
     * `YG崇真楼-A-2023 …`（真机截图确认）—— 教室号被砍掉正好是最有用的部分。
     */
    private const val DETAIL_MAX = 22

    /** 时间列现在是起止区间：`19:00–21:25` = 11 字符 */
    private const val TIME_MAX = 12

    /** 顶部通知条：一条标题，≤ 14 汉字 */
    private const val BANNER_MAX = 14

    /**
     * 顶部日期头：`12月10日 周四 · 今日 3 节`。
     *
     * 16 会被裁成 `12月10日 周四 · 今日 ...`（真机截图确认）——
     * 中文按字算宽度，这句话本身就有 17–19 个字符。
     */
    private const val HEADER_MAX = 24

    /**
     * 通知条占掉的高度（标题 12 + 下间距 6）—— 时间轴预算要相应减少，
     * 否则有通知的那天会挤掉一条课程。
     */
    private const val BANNER_BLOCK_DP = 20

    private const val KEY_CLASS = "widget_class_code"

    /** 行首标签：带签到的行标一个「签」字 */
    private const val TAG_CHECKIN = "签"

    /** 备料上限：渲染层再按实际尺寸取前 N 条 */
    private const val ROWS_PREPARED_MAX = 6

    /** 课程与签到合并的时间窗口：开始时刻相差 15 分钟以内才算同一节课 */
    private const val MERGE_WINDOW_MS = 15 * 60_000L

    /** 4×2 最多三行：3×26 + 1 + 4 + 24 = 107dp，稳落在 116dp 内容区里 */
    private const val DAY_ROWS_MAX = 3
}
