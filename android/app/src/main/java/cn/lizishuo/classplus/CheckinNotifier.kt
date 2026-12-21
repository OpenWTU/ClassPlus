package cn.lizishuo.classplus

import android.app.NotificationManager
import android.content.Context
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import kotlin.math.roundToInt

/**
 * 签到窗口的「强通知」（Android 16 Live Updates 的载体）。
 *
 * ## 它做什么
 *
 * 把 `GET /checkin/todo` 收敛成**一条**常驻通知随状态就地更新：
 * 签到中 → 迟到 → 待签退 → 签退中 → 完成后撤掉。
 *
 * 这是 Live Updates 的核心形态：不是"每次都弹一条新通知"，
 * 而是同一个 id 的通知走完整个旅程，用户在锁屏/状态栏看到的是
 * "这件事现在到哪一步了"。
 *
 * ## 它不做什么
 *
 * - **不算相位**。相位只认服务端下发的 `phase`。本地时钟偏一分钟就可能
 *   把"迟到"算成"签到中" —— 那意味着学分判错。
 * - **不自己取号/签到**。这里只负责"告诉用户该点了"，动作仍然在网页里完成。
 *
 * ## 降级
 *
 * 真正的 promoted（状态栏 chip + 锁屏置顶）只在 Android 16 QPR1+ 才有，
 * 且要国产 ROM 实现。低于此版本时同一条通知照样会显示，
 * 只是不被系统特殊对待 —— 带倒计时的常驻通知本身就已经比默认强。
 * 渲染层（`NotifyHelper.build`）按版本挑样式，这里不关心。
 */
object CheckinNotifier {

    /** 通知 id 固定：同一个 id 反复 notify 是原地更新 */
    private const val ID = NotifyHelper.ID_CHECKIN_LIVE

    /** 服务 60 秒循环、WorkManager、闹钟广播三处会并发刷新，串行化避免旧快照覆盖新状态 */
    private val refreshMutex = Mutex()

    /** 上一次下发的 Live Update 相位，用于避免每分钟刷新重复震动 */
    @Volatile
    private var lastLivePhase: LiveUpdatePhase? = null

    /**
     * 一条待处理的活动及其**有效窗口**。
     *
     * 提在对象级而不是函数内，是为了让 `buildSpec` / `actionableSpec` /
     * `waitingSpec` 三个函数共用同一份结构 —— 函数内定义的 data class
     * 无法跨函数使用，之前为此写过一段反射读取字段的代码，既慢又脆。
     */
    private data class Entry(
        val item: JSONObject,
        val phase: String,
        val action: String,
        /**
         * 当前相位窗口的起始/结束（签到窗口、迟到窗口、签退窗口…）。
         * 只用于**倒计时文案**，不再拿它当进度条的时间轴。
         */
        val startMs: Long,
        val endMs: Long,
        /**
         * 整场活动的上课时间轴（`startAt → endAt`）。
         *
         * 进度条按这条走。原来用 `startMs/endMs`（即当前相位窗口），
         * 结果是：签到中 → 进度条按 30 分钟的签到窗口跑；一进迟到相位
         * 又换成迟到窗口从头开始 —— 用户看到的是一条反复归零的条，
         * 完全不像"上课进度"。
         */
        val classStartMs: Long,
        val classEndMs: Long,
        /**
         * 这个活动是否要求签退。
         *
         * 必须用服务端下发的 `allowCheckout`，**不能**用
         * `windows.checkoutEnd` —— 后者总是有值（`phaseWindows` 的产物，
         * 与策略无关）。实测「12-09 大学英语Ⅰ」没开签退，
         * 却因为看 checkoutEnd 而提示了"12:20 可签退"。
         */
        val allowCheckout: Boolean,
    )

    /**
     * 刷新一次。
     *
     * 由 `PresenceForegroundService` 的 60 秒节拍调用。
     * 60 秒足够让"还剩 N 分钟"看起来是活的，又不会因为太频繁
     * 被系统判定为高频更新而失去晋升资格。
     */
    /**
     * 小组件用的显示摘要。
     *
     * 由 [summarize] 产出，和通知走**同一个**判定，只是输出形式不同
     * （小组件不能显示进度条和 chip，只需要一行状态 + 一个按钮）。
     */
    data class Summary(
        val status: String,
        val actionLabel: String,
        val actionLink: String,
        /** `checkin` / `late` / `checkout` / `class` / `idle` —— **4×2** 据此换状态胶囊底色 */
        val tone: String,
        /**
         * 当前窗口的进度百分比（0–100）；null 表示没有"进行中"的区间可画。
         *
         * 小组件用它画底部那条细线 —— 进度是最省字的状态表达，
         * 用户不用读"还剩 12 分钟"就知道快到点了。
         */
        val progress: Int? = null,
        /*
          下面四个字段只服务 2×2。4×2 有整行空间，用 status 就够了。

          为什么是"成品文案"而不是原始数据：渲染侧（AppWidgetProvider）
          在桌面进程里跑，没有网络上下文、也不该有业务判断 ——
          否则一定会出现「桌面写着去签到，点进去 App 说已签到」。
        */
        /** 行动态的语境行：`还剩 12 分` */
        val contextText: String = "",
        /**
         * 2×2 的色调，只有三值：`action`（该动手，蓝）/
         * `done`（已完成，绿）/ `idle`（还没到，中性）。
         *
         * 和上面的 `tone` 分开是因为语义不同：`tone` 描述"处在什么阶段"
         * （4×2 的胶囊要用 checkin/late/checkout/class 四种底色），
         * 这里只回答"该不该动手"——一种颜色对一种含义。
         */
        val smallTone: String = "idle",
        /** 2×2 的进度条该不该出现（状态 4 有区间但不该画） */
        val barVisible: Boolean = false,
        /*
          2×2 的两行小字。

          加了状态胶囊之后，原来的 verdict/note 就重复了：胶囊已经说了
          「已签到」，再在 26sp 上写一遍是浪费整张卡最大的一块字。
          所以 2×2 和 4×2 共用 focusValue/focusUnit 当大字，另外两行是：
            · smallMeta —— 动作词或时刻（`签退` / `18:45–19:00` / `已收尾`）
            · smallNote —— 哪节课，或行动态的紧迫信息（`还剩 12 分`）
        */
        val smallMeta: String = "",
        val smallNote: String = "",
        /*
          4×2 的焦点三件。

          为什么把原来的 `status`（一句话「签到中 · 剩12分」）拆开：
          那句话既是状态又是倒计时，于是既不能放大也不能缩小 ——
          这正是 4×2 层级做不出来的根因。拆成两个层级之后，
          "还剩多久"才能单独提到 26sp，而"在签什么"留在 16dp 的胶囊里。
        */
        /** 焦点标签：`还剩` / `签退` / `开始` */
        val focusLabel: String = "",
        /** 焦点数值：数字或 `HH:mm`，硬性 ≤5 个字符宽（26sp × 5 = 70dp < 78dp） */
        val focusValue: String = "",
        /** 焦点单位：`分` 或空串（时刻不带单位） */
        val focusUnit: String = "",
    )

    /**
     * 把 `/checkin/todo` 收敛成一句话 + 一个动作。
     *
     * ## 为什么要和通知共用判定
     *
     * 如果小组件自己写一遍"现在该签什么"，必然出现
     * 「桌面写着去签到，点进去 App 说已签到」这种互相矛盾。
     * 所以两边都从 [resolveState] 取结论。
     */
    fun summarize(snapshot: JSONObject?): Summary? = when (val state = resolveState(snapshot)) {
        /*
          2×2 的文案在这里就拼成成品，渲染侧只管往 TextView 里塞。

          长度是硬约束，写死在这里是为了不让任何一个分支偷偷变长：
            · focusValue ≤ 5 个字符宽（26sp 时 2×2 的 86dp / 4×2 的 78dp 都装得下）
            · status（胶囊词）≤ 4 个汉字
            · smallMeta / smallNote / contextText ≤ 7 个汉字宽（10sp）
            · 按钮只用 2 个字：`签到` / `签退`
        */
        is State.Actionable -> {
            val isCheckout = state.action == "checkout"
            val isLate = !isCheckout && state.phase == "late"
            val verb = if (isCheckout) "签退中" else if (isLate) "迟到签到" else "签到中"

            Summary(
                /**
                 * 4×2 的状态胶囊只有约 100dp（底部一行要放下两个按钮）。
                 * 容不下"剩 12 分 · 12:35 前"，所以数字两侧不留空格，
                 * 截止时刻留给通知正文 —— 那条空间充裕，点开也能看到。
                 */
                status = if (isLate) "迟到签到" else if (isCheckout) "签退中" else "签到中",
                actionLabel = if (isCheckout) "签退" else "签到",
                actionLink = "/checkin",
                tone = when {
                    isCheckout -> "checkout"
                    isLate -> "late"
                    else -> "checkin"
                },
                progress = windowProgress(state.classStartMs, state.classEndMs),
                /*
                  行动态的语境行。

                  容量是硬约束：卡片内容宽 86dp、字号 11sp，一个汉字 11dp、
                  一个半角字符约 6dp —— 这一行只放得下约 7.8 个汉字宽。
                  实测「还剩 12 分 · 高等数学Ⅰ」= 11.3 个汉字宽，
                  渲染出来是「还剩 12 分 · …」，课程名全被省略号吃掉，
                  还留一个孤零零的分隔点。所以**不拼课程名**：
                  点进去就知道是哪节课，这一行只回答"还剩多久"。

                  迟到也不再换琥珀色按钮 —— 琥珀会打破"蓝＝该动手"这个唯一
                  映射，而迟到并不改变"该不该动手"的答案，答案写在文字里。
                  同样受宽度限制，这里把空格省掉才塞得下。
                */
                contextText = if (isLate) {
                    "已迟到 · 剩${state.remainingMin}分"
                } else {
                    "还剩 ${state.remainingMin} 分"
                },
                smallTone = "action",
                /*
                  行动态的小字只给"窗口"这种此刻才有的信息 ——
                  剩余分钟数已经在下方那行说过了，不重复。
                */
                /*
                  只放一个时刻，不放区间：`18:45–19:00` 有 11 个字符，
                  加上胶囊就超出 86dp，会被截成「18:45–…」。
                */
                smallMeta = if (isCheckout) clock(state.endMs) else clock(state.startMs),
                smallNote = contextTextFor(state.remainingMin, isLate),
                focusLabel = "还剩",
                focusValue = "${state.remainingMin}",
                focusUnit = "分",
            )
        }
        is State.Waiting -> Summary(
            status = "已签到",
            actionLabel = "查看",
            actionLink = "/checkin",
            tone = "idle",
            smallTone = "done",
            smallMeta = "签退",
            smallNote = courseNameOf(state.title).ifBlank { "等你签退" },
            focusLabel = "签退",
            focusValue = state.checkoutAtClock ?: "待定",
            focusUnit = "",
        )
        is State.InClass -> {
            /**
             * 4×2 的状态行只保留一句。
             * 签到即完成的课（不开签退）只说进度 —— 别提示签退。
             */
            val needCheckout = state.expectCheckout && state.signedIn && !state.signedOut
            /** 已签退时不做任何提示：这张卡的任务已经完成了 */
            val done = state.signedOut
            Summary(
                status = when {
                    done -> "已签退"
                    state.signedIn -> "已签到"
                    else -> "上课中"
                },
                actionLabel = if (needCheckout) "签退" else "课表",
                actionLink = if (needCheckout) "/checkin" else "/timetable",
                tone = "class",
                progress = windowProgress(state.startMs, state.endMs),
                /*
                  已签退但课还没下 —— 说清"你现在不用做任何事"，而不是留空。
                  还没签退的，优先给具体时刻（学生更信时刻），拿不到才退回动作词。
                */
                smallMeta = when {
                    done -> "已收尾"
                    needCheckout -> "签退"
                    else -> "下课"
                },
                smallNote = state.name,
                smallTone = if (state.signedIn) "done" else "idle",
                /* 已签退就不画进度条了：没有"正在进行的事"，条会变成装饰 */
                barVisible = !done,
                /*
                  焦点在"还要做什么"：
                    · 已签退 → 还剩多久下课（纯信息）
                    · 待签退 → 什么时候能签退（具体时刻比时长更可信）
                    · 其它   → 还剩多久下课
                */
                focusLabel = if (needCheckout) "签退" else "还剩",
                focusValue = when {
                    needCheckout && state.checkoutAtClock != null -> state.checkoutAtClock
                    else -> "${state.remainingMin}"
                },
                focusUnit = if (needCheckout && state.checkoutAtClock != null) "" else "分",
            )
        }
        is State.Upcoming -> Summary(
            actionLabel = "查看",
            actionLink = "/checkin",
            tone = "idle",
            status = "待开始",
            smallTone = "idle",
            smallMeta = "开始",
            smallNote = "开始签到",
            barVisible = state.inMin in 0..60,
            progress = countdownProgress(state.inMin),
            focusLabel = "开始",
            focusValue = "${state.inMin}",
            focusUnit = "分",
        )
        is State.Scheduled -> Summary(
            actionLabel = "查看",
            actionLink = "/checkin",
            tone = "idle",
            status = "待开始",
            /*
              一小时内给相对时间（有紧迫感），一小时外给钟点（"还早"）。
              这个阈值和进度条出现的阈值是同一个 60 分钟 ——
              条的"出现"本身就是第二重信号。
            */
            smallTone = "idle",
            smallMeta = "开始",
            /*
              只放课程名，不拼「开始签到」——「高等数学Ⅰ 开始签到」有 8.3 个
              汉字宽，会被截成「高等数学Ⅰ 开…」。"开始"这层意思由 R1 的
              smallMeta 承担，不需要再说一遍。
            */
            smallNote = courseNameOf(state.title).ifBlank { "开始签到" },
            barVisible = state.inMin <= 60,
            progress = countdownProgress(state.inMin),
            focusLabel = "开始",
            /* 一小时内给相对时间（有紧迫感），一小时外给钟点（"还早"） */
            focusValue = if (state.inMin <= 60) "${state.inMin}" else state.atClock,
            focusUnit = if (state.inMin <= 60) "分" else "",
        )
        State.None -> null
    }

    /**
     * 去掉活动标题里的日期前缀。
     *
     * `/checkin/todo` 的 `title` 形如 `12-09 高等数学Ⅰ` —— 2×2 只有 86dp 宽，
     * 一个 "12-09 " 就吃掉 30dp（约三分之一行宽），而日期在 2×2 上毫无信息量
     * （卡就在桌面上，用户知道今天几号）。4×2 有整行空间，那边不裁。
     */
    private fun courseNameOf(title: String): String =
        title.replaceFirst(Regex("^\\d{1,2}-\\d{1,2}\\s+"), "").trim()

    /** 行动态的紧迫信息：正常说还剩多久，迟到先说迟到 */
    private fun contextTextFor(remainingMin: Int, isLate: Boolean): String =
        if (isLate) "已迟到 · 剩${remainingMin}分" else "还剩 $remainingMin 分"

    /**
     * 到下一个活动为止的进度：进入 60 分钟窗口后从 0 填到 100。
     *
     * 超过 60 分钟返回 null —— 小组件不画空轨道。空轨道会被读成
     * "卡住了 / 在加载"，而不是"还早"。
     */
    private fun countdownProgress(inMin: Int): Int? {
        if (inMin < 0 || inMin > 60) return null
        return (((60 - inMin).toDouble() / 60) * 100).roundToInt().coerceIn(0, 100)
    }

    /** 状态机的三种结果（None 用 `object` 表示"无"） */
    private sealed interface State {
        data class Actionable(
            val title: String,
            val phase: String,
            val action: String,
            /** 当前相位窗口（倒计时用） */
            val startMs: Long,
            val endMs: Long,
            /** 上课时间轴（进度条用） */
            val classStartMs: Long,
            val classEndMs: Long,
            val remainingMin: Int,
            /**
             * 分段权重：[正常签到段, 迟到段]。
             *
             * 只有签到这个场景有意义 —— 学生看到条被切成两截，
             * 就知道"再过一会儿就进迟到区了"，比单纯一个百分比直观。
             * 签退只有一个段，不传（null = 不画分段）。
             */
            val segmentLengths: List<Int>? = null,
        ) : State

        data class Waiting(val title: String, val reason: String, val checkoutAtClock: String?) : State

        data class Upcoming(val inMin: Int) : State

        /**
         * 有签到安排，但还早（超过 30 分钟）。
         *
         * ## 为什么需要这个状态
         *
         * 原来超过 30 分钟一律返回 `None`，小组件就显示"暂无签到安排" ——
         * 可实际上晚上 18:45 就有高数签到（实测 nextAt=18:45）。
         * "暂时不用签"和"今天没有签到"是两件事，不能都写成一句。
         */
        data class Scheduled(val title: String, val atClock: String, val inMin: Int) : State

        /**
         * 上课中（2026-12-09 补）。
         *
         * 用户要求「签到窗口、签退窗口、上课期间都可以加 Live Update」。
         * 上课期间的信息价值不亚于签到：上什么课、第几节、在哪、
         * 还有多久下课 —— 这是锁屏时最想一眼看到的。
         */
        data class InClass(
            val name: String,
            /** 节次（如 `第 3-5 节`），单独给徽章用 */
            val period: String,
            val detail: String,
            val startMs: Long,
            val endMs: Long,
            val remainingMin: Int,
            /** 这节课已经签到了吗（决定要不要显示"待签退"） */
            val signedIn: Boolean = false,
            /**
             * 签到窗口此刻还开着吗（服务端 `action == "checkin"`）。
             *
             * 没签到 + 窗口已关 = 补签场景。这时候给「去签到」是颗死按钮：
             * 点进去服务端只会回「不在签到时段」。
             */
            val checkinOpen: Boolean = false,
            /** 这节课要求签退吗 —— false 时签到即完成，不该有任何签退提示 */
            val expectCheckout: Boolean = false,
            /** 这节课跨几节（用于把进度条按节切开） */
            val periodCount: Int = 1,
            /** 签退开放的时刻（`HH:mm`）；无则不显示 */
            val checkoutAtClock: String? = null,
            /** 是否已签退 */
            val signedOut: Boolean = false,
        ) : State

        data object None : State
    }

    /**
     * 唯一的状态判定入口。
     *
     * 优先级：可立即操作 > 已签到待签退 > 30 分钟内开放 > 无。
     * 多个活动同时可签时取**截止最早**的（最紧急）。
     */
    /**
     * 唯一的状态判定入口。
     *
     * @param snapshot `/api/checkin/todo` 的响应
     * @param today    `/api/timetable/today` 的响应（可空 —— 拿不到就只判签到）
     *
     * 优先级：**可操作签到 > 上课中（含签到信息）> 已签到待签退 > 即将开放 > 无**。
     *
     * ## 为什么"上课中"能盖过"已签到待签退"
     *
     * 一开始把待签退排在前面，理由是"签到有截止时间"。但那是个**被动**状态：
     * 用户已经签到了，只需要知道"什么时候能签退"，没有动作可做。
     * 而上课中的信息更密（上什么、第几节、在哪、还有多久下课），
     * 且用户会反复看。
     *
     * 所以现在把两个**合并**：处在上课中且已签到 → 显示课程进度，
     * 同时在正文里带上"12:20 可签退"。两边信息都不丢。
     */
    private fun resolveState(snapshot: JSONObject?, today: JSONObject? = null): State {
        if (snapshot == null) return inClassState(today) ?: State.None
        val items = snapshot.optJSONArray("items") ?: return inClassState(today) ?: State.None
        val nowMs = parseIso(snapshot.optString("now")) ?: System.currentTimeMillis()

        /**
         * 关键：用服务端的 `action` 判断"要不要用户动手"，**不要**用相位。
         *
         * 反例（真实数据）：某人已签到、相位是 `late` —— 按相位写会得到
         * "迟到签到"，可他早就签过了，等于在催一件已经做完的事。
         * `action` 是服务端综合相位 + 我的记录 + 策略算出的唯一结论
         * （`checkin` / `checkout` / `none`），必须听它的。
         */
        val entries = parseEntries(items)
        val actionable = entries.filter { it.action == "checkin" || it.action == "checkout" }
        actionable.minByOrNull { it.endMs }?.let { e ->
            return State.Actionable(
                title = e.item.optString("title").ifBlank { "签到" },
                phase = e.phase,
                action = e.action,
                startMs = e.startMs,
                endMs = e.endMs,
                classStartMs = e.classStartMs,
                classEndMs = e.classEndMs,
                remainingMin = ((e.endMs - nowMs).coerceAtLeast(0) / 60_000L).toInt(),
                segmentLengths = classSegments(e),
            )
        }

        /**
         * 已签到、未签退的那条 —— **不区分**要不要签退。
         *
         * 这个和下面的 `waitingEntry` 必须分开：
         * `signedIn` 说的是"我已经签过了"，`expectCheckout` 说的是
         * "还欠一次签退"。混成一个字段会出现最尴尬的错：
         * 开签退的课里显示"去签到"（其实刚签过）。
         */
        val signedInEntry = entries.firstOrNull {
            it.item.optJSONObject("myCheckin") != null &&
                it.item.optJSONObject("myCheckout") == null
        }

        /**
         * 还要签退、且还没签的那条。
         *
         * `allowCheckout` 这个条件不能省：不开签退的活动，签到即完成，
         * 再提示"待签退 / X 点可签退"是在催一件不存在的事
         * （实测「12-09 大学英语Ⅰ」allowCheckout=false）。
         */
        // 不能只看第一条已签到记录：多场活动并行时，第一条可能是不要求签退
        // （或已结束）的，真正还欠签退的是后面那条。
        val waitingEntry = entries.firstOrNull {
            it.item.optJSONObject("myCheckin") != null &&
                it.item.optJSONObject("myCheckout") == null &&
                it.allowCheckout
        }

        val checkoutAtClock = waitingEntry?.let { e ->
            val checkoutAtMs = parseIso(e.item.optJSONObject("windows")?.optString("endAt"))
            if (checkoutAtMs != null && checkoutAtMs > nowMs) clock(checkoutAtMs) else null
        }

        /**
         * 上课中：把签到状态**合并进来**，而不是二选一。
         * 这样"上课进度 + 什么时候能签退"同时可见。
         */
        inClassState(today)?.let { inClass ->
            return inClass.copy(
                signedIn = signedInEntry != null,
                checkinOpen = entries.any { it.action == "checkin" },
                expectCheckout = waitingEntry != null,
                checkoutAtClock = checkoutAtClock,
            )
        }

        waitingEntry?.let { e ->
            return State.Waiting(
                title = e.item.optString("title").ifBlank { "签到" },
                reason = e.item.optString("reason").ifBlank { "已签到" },
                checkoutAtClock = checkoutAtClock,
            )
        }

        val nextAt = parseIso(snapshot.optString("nextAt"))
        if (nextAt != null) {
            val inMin = ((nextAt - nowMs) / 60_000L).toInt()
            if (inMin in 0..30) return State.Upcoming(inMin)

            // 还早：给出"几点开始签到"和课程名，而不是含糊地说没有安排
            val soonest = entries.filter { it.phase == "before" }.minByOrNull { it.startMs }
            return State.Scheduled(
                title = soonest?.item?.optString("title").orEmpty(),
                atClock = clock(nextAt),
                inMin = inMin,
            )
        }
        return State.None
    }

    /**
     * 从今日课表里找"正在上"的那节。
     *
     * ## 为什么时间要从课程自己的起止算
     *
     * `/timetable/today` 的 `courses[]` 给了 `timeText`（人类可读，如
     * `09:55-12:20`）和 `state`（`ongoing` / `upcoming` / `done`），
     * 但**没有给 epoch 毫秒**。倒计时和进度条需要精确到毫秒的起止，
     * 所以把 `timeText` 拆出来、按今天的日期拼成时间点。
     *
     * 跨零点的课（极少，比如跨夜自习）会算出负区间，
     * 这里靠 `endMs <= startMs` 判断并跳过 —— 宁可不显示，也不显示错的倒计时。
     */
    private fun inClassState(today: JSONObject?): State.InClass? {
        if (today == null) return null
        val courses = today.optJSONArray("courses") ?: return null
        // 课程时间是学校本地时间（Asia/Shanghai）；用设备时区的“今天”去拼，
        // 手机时区不在 +08 时算出的区间会整体偏移，和 state 对不上。
        val date = today.optString("date")

        for (i in 0 until courses.length()) {
            val c = courses.optJSONObject(i) ?: continue
            if (c.optBoolean("cancelled")) continue
            if (c.optString("state") != "ongoing") continue

            val (startMs, endMs) = courseWindow(c, date) ?: continue
            val nowMs = System.currentTimeMillis()
            if (nowMs < startMs || nowMs > endMs) continue

            val remainingMin = ((endMs - nowMs).coerceAtLeast(0) / 60_000L).toInt()
            val detail = listOf(
                c.optString("periodText"),
                c.optString("location").replace("阳光校区", "").trim(),
                c.optString("teacher"),
            ).filter { it.isNotBlank() }.joinToString(" · ")

            val periods = (c.optInt("endPeriod", 0) - c.optInt("startPeriod", 0) + 1)
                .coerceIn(1, 6)
            return State.InClass(
                name = c.optString("name").ifBlank { "上课中" },
                period = c.optString("periodText"),
                detail = detail,
                startMs = startMs,
                endMs = endMs,
                remainingMin = remainingMin,
                periodCount = periods,
            )
        }
        return null
    }

    /** 把 `timeText`（`09:55-12:20`）+ 当天的日期拼成毫秒区间（学校时区 Asia/Shanghai） */
    private fun courseWindow(course: JSONObject, date: String = ""): Pair<Long, Long>? {
        val text = course.optString("timeText")
        val parts = text.split("-")
        if (parts.size != 2) return null
        val startClock = parts[0].trim()
        val endClock = parts[1].trim()
        if (startClock.length < 4 || endClock.length < 4) return null

        val zone = java.time.ZoneId.of("Asia/Shanghai")
        val day = try {
            if (date.isNotBlank()) java.time.LocalDate.parse(date) else java.time.LocalDate.now(zone)
        } catch (e: Exception) {
            java.time.LocalDate.now(zone)
        }
        val startMs = java.time.LocalDateTime.of(day, parseClock(startClock) ?: return null)
            .atZone(zone).toInstant().toEpochMilli()
        val endMs = java.time.LocalDateTime.of(day, parseClock(endClock) ?: return null)
            .atZone(zone).toInstant().toEpochMilli()
        if (endMs <= startMs) return null
        return startMs to endMs
    }

    private fun parseClock(raw: String): java.time.LocalTime? = try {
        java.time.LocalTime.parse(raw, java.time.format.DateTimeFormatter.ofPattern("H:mm"))
    } catch (e: Exception) {
        try {
            java.time.LocalTime.parse(raw, java.time.format.DateTimeFormatter.ofPattern("HH:mm"))
        } catch (e2: Exception) {
            null
        }
    }

    /**
     * 签到窗口的段长：`[正常段, 迟到段]`，按分钟数成比例。
     *
     * 只有"签到"这个方向画两段；签退只有一段，直接返回 null
     * （画一个只有一段的进度条没有信息量，不如不画）。
     */
    /**
     * 在**上课时间轴**上切出相位分段（签到 / 迟到 / 课后）。
     *
     * 段长是相对权重，系统按比例分配宽度。切分点来自服务端的相位边界，
     * 且一律先夹到 `[classStart, classEnd]` 里 —— 签到窗口通常有一半在上课
     * 开始之前，不夹的话会出现"负长度"或整段越界。
     *
     * 只返回长度 > 0 的段；不足两段就不分段（单段条更好看）。
     */
    private fun classSegments(e: Entry): List<Int>? {
        val w = e.item.optJSONObject("windows") ?: return null
        val lateFrom = parseIso(w.optString("lateFrom")) ?: return null
        val lateUntil = parseIso(w.optString("lateUntil")) ?: return null

        val start = e.classStartMs
        val end = e.classEndMs
        fun minutes(fromMs: Long, toMs: Long): Int {
            val a = fromMs.coerceIn(start, end)
            val b = toMs.coerceIn(start, end)
            return ((b - a) / 60_000L).toInt()
        }

        val parts = listOf(
            minutes(start, lateFrom),        // 正常签到段
            minutes(lateFrom, lateUntil),    // 迟到段
            minutes(lateUntil, end),         // 课后段
        ).filter { it > 0 }

        return if (parts.size >= 2) parts else null
    }

    /** 把 `items` 解析成带有效窗口的条目 */
    private fun parseEntries(items: org.json.JSONArray): List<Entry> {
        val entries = mutableListOf<Entry>()
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val phase = item.optString("phase")
            val action = item.optString("action")
            val w = item.optJSONObject("windows") ?: continue
            val (startIso, endIso) = when (phase) {
                // `before` 也要收：它的 openFrom 就是"几点开始签到"，
                // Scheduled 状态要用它给出具体时刻与课程名
                "before" -> w.optString("openFrom") to w.optString("checkinEnd")
                "checkin" -> w.optString("openFrom") to w.optString("checkinEnd")
                /*
                  补签窗口不一定止于 `lateUntil`：不开签退的活动，
                  服务端把 `late` 一直开到 `endAt + W`，并下发 `checkinUntil`。
                  倒计时必须用它，否则下课前一小时就显示「还剩 0 分钟」。
                */
                "late" -> w.optString("lateFrom") to
                    (w.optString("checkinUntil").ifBlank { w.optString("lateUntil") })
                "checkout" -> w.optString("endAt") to w.optString("checkoutEnd")
                /*
                  `ended` **也必须收进来**（2026-12-09 修）。

                  原来这里写着 `else -> continue`，把 ended 整条丢掉了。
                  后果不明显但很扎心：没开签退的活动，服务端在
                  `lateUntil = endAt − W` 就把相位判成 ended
                  （`resolvePhase` 里 checkout 分支要求 allowCheckout），
                  而课程此时还没下课。条目一消失：

                      signedInEntry = null  →  InClass.signedIn = false
                      →  inClassSpec 给出一颗「去签到」按钮

                  于是「21:25 下课的课，21:10 起通知里冒出一个去签到按钮」——
                  而学生早就签过了，签到窗口也早在 20:15 就关了。

                  窗口给 openFrom → checkoutEnd 只是占位：ended 的条目
                  永远不会变成 actionable，它存在只为了让「我签到过没有」
                  这件事还查得到。
                */
                else -> w.optString("openFrom") to w.optString("checkoutEnd")
            }
            val startMs = parseIso(startIso) ?: continue
            val endMs = parseIso(endIso) ?: continue

            /*
              上课时间轴。`windows.startAt` 是 2026-12-09 新加的字段；
              老版本服务端没有它时，用 `openFrom` 与 `lateFrom` 的中点反推
              （openFrom = startAt − W，lateFrom = startAt + W，中点即 startAt），
              保证升级期间进度条也不会退化成签到窗口。
            */
            val openFromMs = parseIso(w.optString("openFrom"))
            val lateFromMs = parseIso(w.optString("lateFrom"))
            val classStartMs = parseIso(w.optString("startAt"))
                ?: if (openFromMs != null && lateFromMs != null) (openFromMs + lateFromMs) / 2 else startMs
            val classEndMs = parseIso(w.optString("endAt")) ?: endMs

            entries += Entry(
                item = item,
                phase = phase,
                action = action,
                startMs = startMs,
                endMs = endMs,
                classStartMs = classStartMs,
                classEndMs = classEndMs.coerceAtLeast(classStartMs + 60_000L),
                allowCheckout = item.optBoolean("allowCheckout", false),
            )
        }
        return entries
    }

    /**
     * 刷新常驻通知。
     *
     * 两个数据源都要：签到待办决定"该不该催"，
     * 课表决定"在上什么课"（用户要求上课期间也显示 Live Update）。
     * 课表拿不到不影响签到通知 —— 传 null 下去，判定会跳过上课分支。
     */
    suspend fun refresh(context: Context) {
        refreshMutex.withLock {
            val snapshot = ApiClient.getJson(context, "/api/checkin/todo")
            val today = ApiClient.getJson(context, "/api/timetable/today")
            if (snapshot == null && today == null) return

            /**
             * 每次刷新都顺手校准一次闹钟。
             *
             * 放在这里而不是定时任务里：`refresh` 已经被服务循环、Worker、
             * 闹钟自己三处调用，闹钟跟着它重排就**永远对得上最新快照**
             * （活动改时间、临时加自习都会自动跟上）。
             *
             * 但 `/checkin/todo` 请求失败（网络抖动/5xx）时不能拿 null 去校准：
             * `scheduleFromSnapshot(null)` 会清掉原本正确的闹钟。失败时保留旧闹钟。
             */
            if (snapshot != null) CheckinAlarm.scheduleFromSnapshot(context, snapshot)

            val liveModel = buildLiveUpdateModel(snapshot, System.currentTimeMillis())
            if (liveModel != null) {
                val shouldAlert = LiveUpdateEngine.shouldAlert(lastLivePhase, liveModel.phase)
                lastLivePhase = liveModel.phase
                NotifyHelper.deliverLiveUpdate(
                    context = context,
                    model = liveModel,
                    onlyAlertOnce = !shouldAlert,
                )
                return
            }

            val spec = buildSpec(context, snapshot, today)
            if (spec == null) {
                cancel(context)
                return
            }
            lastLivePhase = null
            NotifyHelper.deliver(context, spec)
        }
    }

    fun cancel(context: Context) {
        lastLivePhase = null
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.cancel(ID)
        } catch (e: Exception) {
            // 没有通知权限时 cancel 也可能失败，忽略
        }
    }

    /**
     * 从快照里挑出"现在最该显示的那一条"。
     *
     * 优先级：可立即操作的相位 > 即将开放 > 没有。
     * 状态 → 通知。
     *
     * 只做"渲染"，判定全在 [resolveState]。
     * 这样一处判定同时喂给通知和小组件，不会出现两边说法不一致。
     */
    private fun buildSpec(context: Context, snapshot: JSONObject?, today: JSONObject?): NotificationSpec? =
        when (val state = resolveState(snapshot, today)) {
            is State.Actionable -> actionableSpec(state)
            is State.Waiting -> waitingSpec(state)
            is State.InClass -> inClassSpec(state)
            is State.Upcoming -> upcomingSpec(state)
            /**
             * 还早的签到**不弹常驻通知**：离开始还有几小时就占着状态栏，
             * 属于滥用，也会降低整个应用的 Live Update 晋升资格。
             * 这类信息交给小组件展示（`Scheduled` 在 summarize 里仍会出字）。
             */
            is State.Scheduled -> null
            State.None -> null
        }

    /** 现在该签到/签退：带进度条、倒计时、操作按钮，并请求晋升 */
    private fun actionableSpec(state: State.Actionable): NotificationSpec {
        val remainingMin = state.remainingMin
        val (phaseLabel, actionLabel, shortText) = when {
            state.action == "checkout" -> Triple("签退中", "去签退", "退${remainingMin}min")
            state.phase == "late" -> Triple("迟到签到", "去签到", "迟${remainingMin}min")
            else -> Triple("签到中", "去签到", "签${remainingMin}min")
        }

        /*
          进度条 = **上课进度**，不是签到窗口进度。

          两者差别很大：20:00–21:25 的课、提前 15 分钟开放签到，
          签到窗口是 19:45–20:15，迟到窗口 20:15–21:10，签退 21:10–21:40。
          按窗口算的话，条会在每个相位边界归零重来，用户看到的是
          「走满 → 突然归零 → 再走满」，完全不像在上课。
          按上课时间轴算，条只朝一个方向走，跨相位连续。
        */
        val progress = windowProgress(state.classStartMs, state.classEndMs)

        return NotificationSpec(
            id = ID,
            channel = NotifyHelper.CHANNEL_LIVE,
            title = "${state.title} · $phaseLabel",
            text = "$phaseLabel · 还剩 $remainingMin 分钟",
            bigText = "$phaseLabel · 还剩 $remainingMin 分钟\n窗口 " +
                clock(state.startMs) + "–" + clock(state.endMs),
            link = "/checkin",
            ongoing = true,
            onlyAlertOnce = true,
            shortCriticalText = shortText,
            requestPromoted = true,
            progress = progress,
            progressSegments = state.segmentLengths,
            actions = listOf(NotificationAction(actionLabel, "/checkin")),
        )
    }

    /**
     * 上课中。
     *
     * ## 为什么也请求晋升
     *
     * 用户明确要求"上课期间也加 Live Update"。上课有明确起止、
     * 有可算的进度、用户会反复看"还有多久下课" —— 这正是
     * Live Updates 设计的场景（user-initiated + time-sensitive）。
     *
     * ## chip 文案
     *
     * `课45min`：6 个字符，在 96dp 的 chip 里能完整显示。
     * 状态栏那一小块放不下中文短句，"课"字打头足够识别。
     */
    private fun inClassSpec(state: State.InClass): NotificationSpec {
        /*
          上课中的 `startMs/endMs` 本来就是课堂本身（`courseWindow` 给的），
          所以这里天然就是"上课进度"，和 `actionableSpec` 的上课时间轴同一条。
        */
        val progress = windowProgress(state.startMs, state.endMs)

        /**
         * 正文按"签到状态"分支，因为这三句话才是用户此刻真正关心的：
         *   · 没签到且还没到签到时间 → 只报课程进度
         *   · 已签到、未签退 → 报进度 + 什么时候能签退
         *   · 已签退 → 报进度即可，签退已完成
         */
        val tail = buildString {
            append("还有 ").append(state.remainingMin).append(" 分钟")
            /**
             * 只有**确实要签退**时才提签退。
             *
             * 「12-09 大学英语Ⅰ」没开签退，之前因为看了
             * `windows.checkoutEnd`（它总是有值）而提示"12:20 可签退"，
             * 属于催一件不存在的事。现在以 `expectCheckout` 为准。
             */
            if (state.expectCheckout && !state.signedOut) {
                append(" · ")
                append(if (state.checkoutAtClock != null) "${state.checkoutAtClock} 可签退" else "待签退")
            }
        }
        val text = if (state.detail.isNotBlank()) "${state.detail} · $tail" else tail

        return NotificationSpec(
            id = ID,
            channel = NotifyHelper.CHANNEL_LIVE,
            title = "${state.name} · 上课中",
            text = text,
            bigText = buildString {
                if (state.detail.isNotBlank()) append(state.detail).append('\n')
                append(tail)
                append(" · ")
                append(clock(state.endMs))
                append(" 下课")
            },
            link = "/timetable",
            ongoing = true,
            onlyAlertOnce = true,
            // chip 只有 96dp，"课22min" 6 个字符能完整显示
            shortCriticalText = "课${state.remainingMin}min",
            requestPromoted = true,
            progress = progress,
            /**
             * 按节数切段：4 节课就画 4 块。
             * 每段等权重 —— 节次长度差别不大，按真实分钟数切反而更难读。
             */
            progressSegments = if (state.periodCount > 1) {
                List(state.periodCount) { 1 }
            } else {
                null
            },
            actions = buildList {
                when {
                    // 要签退且已签到、还没签 → 主按钮是签退
                    state.expectCheckout && state.signedIn && !state.signedOut ->
                        add(NotificationAction("去签退", "/checkin"))
                    /*
                      没签到分两种，按钮文案不能一样：
                        · 窗口还开着 → 「去签到」，点了真能签
                        · 窗口已关   → 「去补签」，进 App 走班委补签流程
                      原来一律给「去签到」，窗口关了就变成一颗死按钮。
                    */
                    !state.signedIn -> add(
                        NotificationAction(
                            if (state.checkinOpen) "去签到" else "去补签",
                            "/checkin",
                        ),
                    )
                    // 签到即完成（不要求签退）→ 不给多余的动作按钮
                    else -> Unit
                }
                add(NotificationAction("课表", "/timetable"))
            },
        )
    }

    /**
     * 已签到、等签退。
     *
     * **不请求晋升**：此刻没有"正在进行的窗口"可展示，占着状态栏 chip
     * 是滥用，系统也可能因此降低整个应用的晋升资格。
     * 但保留常驻通知 —— 它提醒用户"还没签退，别忘了"。
     */
    private fun waitingSpec(state: State.Waiting): NotificationSpec = NotificationSpec(
        id = ID,
        channel = NotifyHelper.CHANNEL_LIVE,
        title = "${state.title} · ${state.reason}",
        text = if (state.checkoutAtClock != null) "签退 ${state.checkoutAtClock} 开放" else "待签退",
        link = "/checkin",
        ongoing = true,
        onlyAlertOnce = true,
    )

    /**
     * 还没有可操作窗口时的提示。
     *
     * 同样**不发 promoted**：还没到时间就占据状态栏 chip 是滥用。
     */
    private fun upcomingSpec(state: State.Upcoming): NotificationSpec = NotificationSpec(
        id = ID,
        channel = NotifyHelper.CHANNEL_LIVE,
        title = "签到即将开始",
        text = if (state.inMin <= 0) "签到窗口已开放" else "还有 ${state.inMin} 分钟",
        link = "/checkin",
        ongoing = true,
        onlyAlertOnce = true,
    )

    /** 区间进度（0–100）。区间无效返回 null，让渲染侧隐藏进度条 */
    private fun windowProgress(startMs: Long, endMs: Long): Int? =
        TimeFormatUtils.windowProgress(startMs, endMs)

    /** ISO-8601 → 毫秒。失败返回 null（宁可少显示，也不要显示错的倒计时） */
    private fun parseIso(raw: String?): Long? = TimeFormatUtils.parseIso(raw)

    private fun clock(epochMs: Long): String = TimeFormatUtils.formatClock(epochMs)
    /**
     * 将当前最紧迫的活动快照映射为 [LiveUpdateRenderModel]，供 Android 16+ 实时更新通知渲染。
     * 若当前没有处于签到/签退周期内的活动，或快照缺少完整时间窗，返回 null 回退到标准通知。
     */
    private fun buildLiveUpdateModel(snapshot: JSONObject?, nowMs: Long): LiveUpdateRenderModel? {
        if (snapshot == null) return null
        val items = snapshot.optJSONArray("items") ?: return null
        var best: LiveUpdateRenderModel? = null
        var bestRank = Int.MAX_VALUE
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val phase = item.optString("phase", "")
            if (phase == "ended" || phase == "before") continue

            val w = item.optJSONObject("windows") ?: continue
            val openAtMs = parseIso(w.optString("openFrom")) ?: continue
            val normalEndMs = parseIso(w.optString("checkinEnd")) ?: continue
            val allowCheckout = item.optBoolean("allowCheckout", false)
            /*
               `checkinUntil` 是服务端 checkinDeadline()：开签退 = max(checkinEnd, lateUntil)，
              不开签退 = checkoutEnd。迟到窗口的终止时刻必须用它，
              不能拿 checkinEnd（那只是"正常签到截止"）。
            */
            val lateEndMs = (parseIso(w.optString("checkinUntil"))
                ?: parseIso(w.optString("checkoutEnd"))
                ?: parseIso(w.optString("lateUntil"))
                ?: normalEndMs).coerceAtLeast(normalEndMs)
            /*
              服务端不会直接下发 checkoutOpen：`lateUntil`（endAt − W）就是
              签到彻底截止、签退窗口开启的同一时刻；`checkoutEnd` = endAt + W。
            */
            val checkoutOpenMs = if (allowCheckout) parseIso(w.optString("lateUntil")) else null
            val checkoutEndMs = if (allowCheckout) parseIso(w.optString("checkoutEnd")) else null

            /* `/checkin/todo` 的我的记录字段名是 myCheckin / myCheckout（不是 myIn / myOut） */
            val myIn = item.optJSONObject("myCheckin")
            val myOut = item.optJSONObject("myCheckout")
            val checkedIn = myIn != null && myIn.optString("status", "").isNotBlank()
            val checkedOut = myOut != null && myOut.optString("status", "").isNotBlank()
            val activityId = item.optString("activityId", "")
            val link = if (activityId.isNotBlank()) "/checkin/$activityId" else "/checkin"

            val window = LiveUpdateWindow(
                activityTitle = item.optString("title", "课堂签到"),
                openAtMs = openAtMs,
                normalEndMs = normalEndMs,
                lateEndMs = lateEndMs,
                checkoutOpenMs = checkoutOpenMs,
                checkoutEndMs = checkoutEndMs,
                checkedIn = checkedIn,
                checkedOut = checkedOut,
                link = link,
            )
            val model = LiveUpdateEngine.compute(window, nowMs) ?: continue
            /*
              多场活动并行时优先展示"现在要我动手"的：签到中 / 补签中 / 签退中
              > 上课中（已签到） > 已完成。
            */
            val rank = when (model.phase) {
                LiveUpdatePhase.CHECKIN_NORMAL,
                LiveUpdatePhase.CHECKIN_LATE,
                LiveUpdatePhase.CHECKOUT_OPEN -> 0
                LiveUpdatePhase.IN_CLASS -> 1
                LiveUpdatePhase.PRE_OPEN -> 2
                LiveUpdatePhase.COMPLETED -> 3
            }
            if (rank < bestRank) {
                best = model
                bestRank = rank
            }
        }
        return best
    }

}
