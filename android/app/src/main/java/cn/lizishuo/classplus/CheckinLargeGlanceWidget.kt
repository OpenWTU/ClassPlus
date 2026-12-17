package cn.lizishuo.classplus

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider

/**
 * 签到卡（4×2）—— 「今天还剩什么」。
 *
 * ## 一张把课程和签到混排的时间轴
 *
 * ```
 * ┌──────────────────────────────────────────────────────┐
 * │ ▎ 09:55  大学英语Ⅰ                  已签             │  20dp
 * │ ▎ 14:00  计算机科学导论B                             │  20dp
 * │ ▎ 19:00  高等数学Ⅰ                  签到             │  32dp ← 带详情
 * │        还剩 12 分 · 截止 20:15                        │
 * │                  （弹性）                             │
 * ├──────────────────────────────────────────────────────┤  1dp
 * │ 今日 3 节 · 待签 1                                    │  16dp
 * └──────────────────────────────────────────────────────┘
 * ```
 *
 * ## 为什么课程和签到要分开成行
 *
 * 旧实现假设「一场签到 = 一节课」，把签到状态挂到 `ongoing` / `next`
 * 那一行。真实数据里这个假设不成立：
 *
 * | 现象 | 实例 |
 * |---|---|
 * | 同名同刻的重复活动 | `12-09 大学英语Ⅰ` 有 id 190 / 194；`12-08 晚自习` 有 188 / 189 |
 * | 签到没有对应课程 | `高等数学Ⅰ测试` 20:40、`晚自习` 19:00、`叫姐姐` |
 * | 有课但没签到 | 周四的 `计算机科学导论B` |
 *
 * 所以两种条目**各自成行**，只在「名字规范化后相同 + 开始时刻相差 ≤15 分钟」
 * 时合并成一条 —— 合并后仍保留签到详情，信息不丢，只是不再重复占一行。
 *
 * ## 签到行自带详情
 *
 * `DayRow.detail` 是成品串（`还剩 12 分 · 截止 20:15` / `21:10 后可签退` /
 * `已签到 19:02`），由数据层算好，渲染侧不做任何字符串处理。
 * 带详情的行高 32dp，纯课程行 20dp，按实际占用累加，放不下就截断。
 *
 * ## 为什么不做满幅变色
 *
 * 满幅是 2×2 的特权。4×2 若也满幅，桌面就有两个蓝色大块，
 * 2×2 的「爆发」就不再独特。4×2 的信号只有色标 + 两个字的动作词，约 4% 面积 ——
 * 它的职责是「看全貌」，不是「催人」。
 */
class CheckinLargeGlanceWidget : GlanceAppWidget() {

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snapshot = WidgetData.read(context)

        /*
          真实尺寸只有这里拿得到：Glance 1.2 没有 `LocalSize`，
          `SizeBox` 又是 internal。`getAppWidgetSizes()` 是公开 API，
          取最大的那个尺寸（同一个 id 可能对应多档），据此选密度与行数。

          拿不到就按 140dp 的保守值走 —— 宁可空一点，不要溢出被裁。
        */
        val heightDp = runCatching {
            GlanceAppWidgetManager(context).getAppWidgetSizes(id)
                .maxOfOrNull { it.height.value }
        }.getOrNull() ?: 0f

        provideContent {
            GlanceTheme(colors = widgetColorProviders) {
                LargeCard(context, snapshot, heightDp)
            }
        }
    }
}

/**
 * 两档密度。
 *
 * Glance 1.2 没有 `LocalSize`，拿不到实际尺寸 —— 框架给的做法是
 * `SizeBox(minSize)`：系统会挑**装得下的那一档**里 minSize 最大的。
 *
 * | 档位 | 最小尺寸 | 行高 | 字号 | 行数 |
 * |---|---|---|---|---|
 * | compact | 250 × 140dp | 20 / 32dp | 名 12sp · 时刻 10sp · 详情 10sp | ≤ 4 |
 * | tall | 250 × 176dp | 24 / 38dp | 名 13sp · 时刻 11sp · 详情 11sp | ≤ 4 |
 *
 * 真机实测卡片高度远超 140dp，compact 档会留出大片空白 ——
 * 这就是 tall 档存在的原因（用户反馈"空间很足"）。
 */
@Composable
private fun LargeCard(context: Context, snapshot: WidgetData.Snapshot?, heightDp: Float) {
    /*
      两档密度。分界 176dp：140dp 的卡放不下"13sp + 38dp 行"，
      176dp 以上用松档才不会留下大片空白。
    */
    val dense = heightDp >= DENSE_MIN_HEIGHT_DP
    CardBody(context, snapshot, dense, heightDp)
}

@Composable
private fun CardBody(
    context: Context,
    snapshot: WidgetData.Snapshot?,
    dense: Boolean,
    heightDp: Float,
) {
    val c = GlanceTheme.colors
    /*
      可用高度 = 卡高 − 上下内边距 24 − 底部（细线 1 + 间隙 4 + 统计 16）
                  − 通知条（有的话 20）。
      按行高累加，装几条画几条。
    */
    val banner = snapshot?.banner.orEmpty()
    val header = snapshot?.headerText.orEmpty()
    val focus = snapshot?.focusRow
    /* 焦点单独用大字块渲染，清单里去掉它，避免同一场出现两次 */
    val listRows = snapshot?.dayRows.orEmpty()
        .filter { focus == null || it.name != focus.name || it.time != focus.time }
    /*
      逐块扣：通知条 / 日期头 / 焦点块都是固定占位，
      不扣掉的话列表会把它们挤出去（真机上表现为底部被裁）。
    */
    val rowBudget = (
        (if (heightDp > 0f) heightDp else 140f) - 24f - 21f -
            (if (banner.isNotBlank()) BANNER_BLOCK_DP else 0f) -
            (if (header.isNotBlank()) (if (dense) 22f else 18f) else 0f) -
            (if (focus != null) (if (dense) 46f else 40f) else 0f)
        ).toInt()
    val rowH = if (dense) TALL_ROW_DENSE_DP else TALL_ROW_DP
    val shortH = if (dense) SHORT_ROW_DENSE_DP else SHORT_ROW_DP
    var used = 0
    val rows = listRows.takeWhile {
        val h = if (it.detail.isNotBlank()) rowH else shortH
        if (used + h > rowBudget) return@takeWhile false
        used += h
        true
    }
    /*
      行少时把剩余高度**均摊给每一行**，而不是留一整块空白。
      留白在"内容满载"时是呼吸，在"只有两条"时就是没设计。
      单行最多加 14dp（再多行距就散了），加不完的仍归底部弹性。
    */
    val rowExtra = if (rows.isEmpty()) {
        0
    } else {
        ((rowBudget - used) / rows.size).coerceIn(0, MAX_ROW_EXTRA_DP)
    }

    Box(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(c.surface)
            .clickable(CheckinSmallGlanceWidget.open(snapshot?.actionLink ?: "/timetable")),
    ) {
        Column(
            modifier = GlanceModifier
                .fillMaxSize()
                .padding(horizontal = 14.dp, vertical = 12.dp),
        ) {
            /*
              通知条在最上面：第一眼该回答"有没有事需要我知道"，
              而不是"几点有课"。只有未读或置顶的才占这一行。
            */
            /* 日期头：给卡片一个"今天"的锚点，也让高度用起来 */
            if (header.isNotBlank()) {
                Text(
                    text = header,
                    style = TextStyle(
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Medium,
                        color = c.onSurfaceVariant,
                    ),
                    maxLines = 1,
                )
                VSpace(if (dense) 8 else 4)
            }

            if (banner.isNotBlank()) {
                BannerRow(banner)
                VSpace(4)
            }

            /* 焦点块：整个卡片唯一的大字号，主次就靠它 */
            if (focus != null) {
                FocusBlock(focus, dense)
                VSpace(if (dense) 10 else 6)
            }

            if (rows.isEmpty()) {
                Text(
                    text = context.getString(R.string.widget_day_empty),
                    style = TextStyle(fontSize = 12.sp, color = c.onSurfaceVariant),
                    maxLines = 1,
                )
            } else {
                rows.forEach { TimelineRow(it, dense, rowExtra) }
            }

            Spacer(GlanceModifier.defaultWeight())

            val stat = snapshot?.dayStatText.orEmpty()
            if (stat.isNotBlank()) {
                HairLine(c.surfaceVariant)
                VSpace(4)
                Text(
                    text = stat,
                    style = TextStyle(fontSize = 10.sp, color = c.onSurfaceVariant),
                    maxLines = 1,
                )
            }
        }
    }
}

/**
 * 一条时间轴条目。
 *
 * 两行形态（带详情）：
 * ```
 * ▎ 19:00  高等数学Ⅰ              签到
 *          还剩 12 分 · 截止 20:15
 * ```
 * 单行形态（纯课程 / 无需说明的场次）：
 * ```
 * ▎ 14:00  计算机科学导论B
 * ```
 */
@Composable
private fun TimelineRow(row: WidgetData.DayRow, dense: Boolean, extraDp: Int) {
    val c = GlanceTheme.colors
    val tall = row.detail.isNotBlank()
    val featured = row.state == "ongoing" || row.state == "next"

    /*
      色标：可执行的场次用主色（时间轴上"现在"的位置），
      已过去的用最弱档，其余用中档。
      签到和课程用同一个色标体系 —— 它们在同一条时间轴上，不该有两套语法。
    */
    val markColor: ColorProvider = when {
        featured -> c.primary
        row.state == "done" -> c.outline
        else -> c.surfaceVariant
    }
    val textColor: ColorProvider = when {
        featured -> c.onSurface
        row.state == "done" -> c.outline
        else -> c.onSurfaceVariant
    }
    val actionColor: ColorProvider = when (row.actionTone) {
        "action" -> c.primary
        "late" -> c.error
        "done" -> c.secondary
        else -> c.onSurfaceVariant
    }

    Column(
        modifier = GlanceModifier
            .fillMaxWidth()
            .height(
                (if (tall) {
                    if (dense) TALL_ROW_DENSE_DP else TALL_ROW_DP
                } else {
                    if (dense) SHORT_ROW_DENSE_DP else SHORT_ROW_DP
                }).plus(extraDp).dp,
            )
            .clickable(CheckinSmallGlanceWidget.open(row.link.ifBlank { "/timetable" })),
    ) {
        Row(
            modifier = GlanceModifier
                .fillMaxWidth()
                .height(if (dense) SHORT_ROW_DENSE_DP.dp else SHORT_ROW_DP.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TrackMark(markColor)
            Spacer(GlanceModifier.width(8.dp))
            /*
              标签放在时刻**之前**：扫读顺序是「先看是什么，再看几点」。
              空串时 RowTag 自己不画，宽度不占。
            */
            if (row.tag.isNotBlank()) {
                RowTag(row.tag, row.actionTone)
                Spacer(GlanceModifier.width(6.dp))
            }
            Text(
                text = row.time,
                style = TextStyle(
                    /*
                      时间列现在是起止区间（11 个字符），比单个时刻宽一倍多。
                      降到 10sp 才放得进 222dp 的宽度预算：
                      3(色标)+8+16(标签)+6+60(区间)+8+96(名 8 汉字)+24(动作词) = 221dp
                    */
                    fontSize = if (dense) 11.sp else 10.sp,
                    fontWeight = FontWeight.Medium,
                    color = textColor,
                ),
                maxLines = 1,
            )
            Spacer(GlanceModifier.width(8.dp))
            /*
              名字吃弹性宽度，动作词保底。
              Row 先量固定宽度的孩子（时刻 / 标签 / 动作词），再把剩下的
              全给 name —— 于是名字永远占满可用宽度，超长才 ellipsize，
              而不是像之前那样按 7 字硬裁、右边空一大片。
            */
            Text(
                text = row.name,
                modifier = GlanceModifier.defaultWeight(),
                style = TextStyle(
                    fontSize = if (dense) 13.sp else 12.sp,
                    fontWeight = if (featured) FontWeight.Bold else FontWeight.Normal,
                    color = textColor,
                ),
                maxLines = 1,
            )
            /*
              动作词是这一行的"结论"：签到 / 迟到 / 签退 / 已签 / 未签。
              只出现在需要说明的行，空串就不画 —— 三行都标等于都没标。
            */
            if (row.actionWord.isNotBlank()) {
                Text(
                    text = row.actionWord,
                    style = TextStyle(
                        fontSize = if (dense) 13.sp else 12.sp,
                        fontWeight = FontWeight.Bold,
                        color = actionColor,
                    ),
                    maxLines = 1,
                )
            }
        }

        if (tall) {
            /* 详情行：与名称左对齐（缩进 = 色标 3 + 间距 8 = 11dp） */
            Row(modifier = GlanceModifier.fillMaxWidth()) {
                Spacer(GlanceModifier.width(11.dp))
                Text(
                    text = row.detail,
                    style = TextStyle(
                        fontSize = if (dense) 11.sp else 10.sp,
                        /*
                          详情是"事实"，不是"结论" —— 永远用弱色，
                          包括可执行场次。否则它会和上面的动作词抢注意力。
                        */
                        color = c.onSurfaceVariant,
                    ),
                    maxLines = 1,
                )
            }
        }
    }
}

/**
 * 顶部通知条：`▮通知  【置顶】下午停课`。
 *
 * 用 `outline` 色标而不是主色 —— 主色在时间轴上表示「现在该动手」，
 * 通知不是"现在该动手"，它是"顺便告诉你"。抢了主色，时间轴就失去焦点。
 */
@Composable
private fun BannerRow(text: String) {
    val c = GlanceTheme.colors
    Row(
        modifier = GlanceModifier.fillMaxWidth().height(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TrackMark(c.outline)
        Spacer(GlanceModifier.width(6.dp))
        Text(
            text = "通知",
            style = TextStyle(
                fontSize = 10.sp,
                fontWeight = FontWeight.Bold,
                color = c.outline,
            ),
            maxLines = 1,
        )
        Spacer(GlanceModifier.width(6.dp))
        Text(
            text = text,
            style = TextStyle(fontSize = 10.sp, color = c.onSurfaceVariant),
            maxLines = 1,
        )
    }
}

/** 行少时每行最多再加这么多高度，用来吃掉空白 */
private const val MAX_ROW_EXTRA_DP = 14

/** 密度分界：≥176dp 用松档（13sp / 24·38dp 行高） */
private const val DENSE_MIN_HEIGHT_DP = 176f

/** 顶部通知条占的高度（12dp 标题 + 6dp 间距 + 2dp 余量） */
private const val BANNER_BLOCK_DP = 20f

/**
 * 焦点块：整张卡唯一的大字号。
 *
 * ```
 * 签  高等数学Ⅰ                    18:45 开签
 *     19:00–21:25 · 还剩 12 分 · 截止 20:15
 * ```
 *
 * 名字 15sp Bold —— 比下面课程清单的 11sp 大一个量级，主次一眼分得开。
 * 这也是当初设计稿说的「4×2 的职责是看全貌」与「2×2 负责催人」之间的
 * 折中：焦点不铺满整卡（那是 2×2），但必须有一个明确的第一落点。
 */
@Composable
private fun FocusBlock(row: WidgetData.DayRow, dense: Boolean) {
    val c = GlanceTheme.colors
    val actionColor: ColorProvider = when (row.actionTone) {
        "action" -> c.primary
        "late" -> c.error
        "done" -> c.secondary
        else -> c.onSurfaceVariant
    }
    Column(modifier = GlanceModifier.fillMaxWidth()) {
        Row(
            modifier = GlanceModifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (row.tag.isNotBlank()) {
                RowTag(row.tag, row.actionTone)
                Spacer(GlanceModifier.width(6.dp))
            }
            Text(
                text = row.name,
                modifier = GlanceModifier.defaultWeight(),
                style = TextStyle(
                    fontSize = if (dense) 17.sp else 15.sp,
                    fontWeight = FontWeight.Bold,
                    color = c.onSurface,
                ),
                maxLines = 1,
            )
            if (row.actionWord.isNotBlank()) {
                Spacer(GlanceModifier.width(6.dp))
                Text(
                    text = row.actionWord,
                    style = TextStyle(
                        fontSize = if (dense) 12.sp else 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = actionColor,
                    ),
                    maxLines = 1,
                )
            }
        }
        VSpace(2)
        Row(modifier = GlanceModifier.fillMaxWidth()) {
            Spacer(GlanceModifier.width(if (row.tag.isNotBlank()) 21.dp else 11.dp))
            Text(
                text = listOf(row.time, row.detail)
                    .filter { it.isNotBlank() }
                    .joinToString(" · "),
                style = TextStyle(fontSize = if (dense) 11.sp else 10.sp, color = c.onSurfaceVariant),
                maxLines = 1,
            )
        }
    }
}

/** 单行条目高度（12sp 一行 + 上下各 4dp） */
private const val SHORT_ROW_DP = 20

/** 带详情条目高度（名称行 20 + 详情行 12） */
private const val TALL_ROW_DP = 32

/** dense 档：名字 13sp，行距加宽 */
private const val SHORT_ROW_DENSE_DP = 24

/** dense 档：两行，名称行 24 + 详情行 14 */
private const val TALL_ROW_DENSE_DP = 38

/**
 * 接收器。
 *
 * ⚠️ 类名固定：改动等于换组件身份，桌面旧实例会失效。
 */
class CheckinLargeGlanceReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = CheckinLargeGlanceWidget()
}
