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
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider

/**
 * 4×2 / 4×3 今日日程与签到仪表盘小组件（Bento 多层卡片重构版）。
 *
 * 视觉架构：
 * 1. 顶栏：左侧品牌指示点 + 日期头，右侧未读公告胶囊（直达 `/notices`）；
 * 2. 置顶公告条（可选）：圆角浅底容器，点击直达通知中心；
 * 3. 焦点签到高亮卡（`focusRow` 存在时）：独立 14dp 圆角语义高亮容器，承载当前最紧迫场次与右侧动作药丸；
 * 4. 今日日程时间轴：圆角状态竖条 + 类型徽标 + 时刻 + 课程名 + 右侧状态药丸，按可用高度自动裁剪不溢出；
 * 5. 底部快捷栏：左侧今日统计 + 右侧「课表」「待办」一键直达微药丸。
 *
 * Receiver 类名 `CheckinLargeGlanceReceiver` 保持稳定，确保桌面已有实例无缝升级。
 */
class CheckinLargeGlanceWidget : GlanceAppWidget() {

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snapshot = WidgetData.read(context)
        val heightDp = runCatching {
            GlanceAppWidgetManager(context).getAppWidgetSizes(id)
                .maxOfOrNull { it.height.value }
        }.getOrNull() ?: 0f

        provideContent {
            GlanceTheme(colors = widgetColorProviders) {
                LargeBentoDashboard(context, snapshot, heightDp)
            }
        }
    }
}

private const val DENSE_MIN_HEIGHT_DP = 176f
private const val BANNER_BLOCK_DP = 28f
private const val TALL_ROW_DP = 36
private const val TALL_ROW_DENSE_DP = 40
private const val SHORT_ROW_DP = 24
private const val SHORT_ROW_DENSE_DP = 28

@Composable
private fun LargeBentoDashboard(
    context: Context,
    snapshot: WidgetData.Snapshot?,
    heightDp: Float,
) {
    val c = GlanceTheme.colors
    val dense = heightDp >= DENSE_MIN_HEIGHT_DP
    val banner = snapshot?.banner.orEmpty()
    val unread = snapshot?.unreadCount ?: 0
    val header = snapshot?.headerText.orEmpty().ifBlank { "今日日程" }
    val focus = snapshot?.focusRow

    val listRows = snapshot?.dayRows.orEmpty()
        .filter { focus == null || it.name != focus.name || it.time != focus.time }

    val availableBudget = (
        (if (heightDp > 0f) heightDp else 148f) - 24f - 26f - 24f -
            (if (banner.isNotBlank()) BANNER_BLOCK_DP else 0f) -
            (if (focus != null) (if (dense) 58f else 50f) else 0f)
        ).toInt().coerceAtLeast(0)

    val rowH = if (dense) TALL_ROW_DENSE_DP else TALL_ROW_DP
    val shortH = if (dense) SHORT_ROW_DENSE_DP else SHORT_ROW_DP
    var used = 0
    val rows = listRows.takeWhile {
        val h = if (it.detail.isNotBlank()) rowH else shortH
        if (used + h > availableBudget) return@takeWhile false
        used += h
        true
    }

    Box(
        modifier = GlanceModifier
            .fillMaxSize()
            .cornerRadius(22.dp)
            .background(c.surface)
            .clickable(CheckinSmallGlanceWidget.open(snapshot?.actionLink ?: "/checkin")),
    ) {
        Column(
            modifier = GlanceModifier
                .fillMaxSize()
                .padding(horizontal = 14.dp, vertical = 12.dp),
        ) {
            // 1. 顶栏：日期与状态胶囊
            Row(
                modifier = GlanceModifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                StatusDot(
                    color = if (focus?.actionTone == "action") c.primary else c.secondary,
                    sizeDp = 7,
                )
                Spacer(GlanceModifier.width(6.dp))
                Text(
                    text = header,
                    modifier = GlanceModifier.defaultWeight(),
                    style = TextStyle(
                        fontSize = if (dense) 12.sp else 11.sp,
                        fontWeight = FontWeight.Bold,
                        color = c.onSurface,
                    ),
                    maxLines = 1,
                )
                if (unread > 0) {
                    Spacer(GlanceModifier.width(6.dp))
                    Box(modifier = GlanceModifier.clickable(CheckinSmallGlanceWidget.open("/notices"))) {
                        StatusPill(
                            text = "通知 $unread",
                            bg = c.tertiaryContainer,
                            fg = c.onTertiaryContainer,
                            fontSizeSp = 9,
                        )
                    }
                }
            }

            // 2. 置顶/未读公告条
            if (banner.isNotBlank()) {
                VSpace(6)
                Row(
                    modifier = GlanceModifier
                        .fillMaxWidth()
                        .cornerRadius(10.dp)
                        .background(c.tertiaryContainer)
                        .clickable(CheckinSmallGlanceWidget.open("/notices"))
                        .padding(horizontal = 9.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "公告",
                        style = TextStyle(
                            fontSize = 9.sp,
                            fontWeight = FontWeight.Bold,
                            color = c.tertiary,
                        ),
                        maxLines = 1,
                    )
                    Spacer(GlanceModifier.width(6.dp))
                    Text(
                        text = banner,
                        modifier = GlanceModifier.defaultWeight(),
                        style = TextStyle(
                            fontSize = 10.sp,
                            color = c.onTertiaryContainer,
                        ),
                        maxLines = 1,
                    )
                }
            }

            // 3. 焦点签到高亮卡
            if (focus != null) {
                VSpace(8)
                FocusHighlightCard(focus = focus, dense = dense)
            }

            // 4. 今日日程时间轴
            if (rows.isNotEmpty()) {
                VSpace(8)
                Column(modifier = GlanceModifier.fillMaxWidth()) {
                    rows.forEachIndexed { idx, row ->
                        if (idx > 0) VSpace(if (dense) 6 else 4)
                        TimelineItemRow(row = row, dense = dense)
                    }
                }
            } else if (focus == null) {
                VSpace(8)
                Box(
                    modifier = GlanceModifier
                        .fillMaxWidth()
                        .cornerRadius(12.dp)
                        .background(c.surfaceVariant)
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    Text(
                        text = context.getString(R.string.widget_day_empty),
                        style = TextStyle(fontSize = 11.sp, color = c.onSurfaceVariant),
                        maxLines = 1,
                    )
                }
            }

            Spacer(GlanceModifier.defaultWeight())

            // 5. 底部统计与快捷直达栏
            HairLine(c.outline)
            VSpace(6)
            Row(
                modifier = GlanceModifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = snapshot?.dayStatText.orEmpty().ifBlank {
                        context.getString(R.string.widget_day_tail_empty)
                    },
                    modifier = GlanceModifier.defaultWeight(),
                    style = TextStyle(
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Medium,
                        color = c.onSurfaceVariant,
                    ),
                    maxLines = 1,
                )
                QuickChip(label = "课表", link = "/timetable")
                Spacer(GlanceModifier.width(5.dp))
                QuickChip(label = "待办", link = "/todos")
            }
        }
    }
}

@Composable
private fun FocusHighlightCard(focus: WidgetData.DayRow, dense: Boolean) {
    val c = GlanceTheme.colors
    val (cardBg, titleColor, subColor) = when (focus.actionTone) {
        "action" -> Triple(c.primaryContainer, c.onPrimaryContainer, c.primary)
        "late" -> Triple(c.errorContainer, c.onErrorContainer, c.error)
        "done" -> Triple(c.secondaryContainer, c.onSecondaryContainer, c.secondary)
        else -> Triple(c.surfaceVariant, c.onSurface, c.onSurfaceVariant)
    }

    Row(
        modifier = GlanceModifier
            .fillMaxWidth()
            .cornerRadius(14.dp)
            .background(cardBg)
            .clickable(CheckinSmallGlanceWidget.open(focus.link))
            .padding(horizontal = 11.dp, vertical = if (dense) 9.dp else 7.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TrackMark(color = subColor, heightDp = if (focus.detail.isNotBlank()) 28 else 18)
        Spacer(GlanceModifier.width(8.dp))
        Column(modifier = GlanceModifier.defaultWeight()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (focus.tag.isNotBlank()) {
                    RowTag(text = focus.tag, tone = focus.actionTone)
                    Spacer(GlanceModifier.width(5.dp))
                }
                Text(
                    text = focus.name,
                    modifier = GlanceModifier.defaultWeight(),
                    style = TextStyle(
                        fontSize = if (dense) 14.sp else 13.sp,
                        fontWeight = FontWeight.Bold,
                        color = titleColor,
                    ),
                    maxLines = 1,
                )
            }
            val meta = listOf(focus.time, focus.detail).filter { it.isNotBlank() }.joinToString(" · ")
            if (meta.isNotBlank()) {
                VSpace(2)
                Text(
                    text = meta,
                    style = TextStyle(
                        fontSize = if (dense) 11.sp else 10.sp,
                        color = subColor,
                    ),
                    maxLines = 1,
                )
            }
        }
        if (focus.actionWord.isNotBlank()) {
            Spacer(GlanceModifier.width(8.dp))
            ActionPill(text = focus.actionWord, tone = focus.actionTone)
        }
    }
}

@Composable
private fun TimelineItemRow(row: WidgetData.DayRow, dense: Boolean) {
    val c = GlanceTheme.colors
    val barColor: ColorProvider = when {
        row.actionTone == "action" -> c.primary
        row.actionTone == "late" -> c.error
        row.actionTone == "done" -> c.secondary
        row.state == "ongoing" -> c.primary
        row.state == "next" -> c.tertiary
        row.state == "done" -> c.outline
        else -> c.outline
    }
    val nameColor: ColorProvider = if (row.state == "done") c.onSurfaceVariant else c.onSurface

    Row(
        modifier = GlanceModifier
            .fillMaxWidth()
            .clickable(CheckinSmallGlanceWidget.open(row.link))
            .padding(horizontal = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TrackMark(color = barColor, heightDp = if (row.detail.isNotBlank()) 24 else 15)
        Spacer(GlanceModifier.width(7.dp))
        if (row.tag.isNotBlank()) {
            RowTag(text = row.tag, tone = row.actionTone)
            Spacer(GlanceModifier.width(5.dp))
        }
        if (row.time.isNotBlank()) {
            Text(
                text = row.time,
                style = TextStyle(
                    fontSize = if (dense) 11.sp else 10.sp,
                    fontWeight = FontWeight.Medium,
                    color = c.onSurfaceVariant,
                ),
                maxLines = 1,
            )
            Spacer(GlanceModifier.width(7.dp))
        }
        Column(modifier = GlanceModifier.defaultWeight()) {
            Text(
                text = row.name,
                style = TextStyle(
                    fontSize = if (dense) 12.sp else 11.sp,
                    fontWeight = if (row.state == "ongoing" || row.state == "next") FontWeight.Bold else FontWeight.Normal,
                    color = nameColor,
                ),
                maxLines = 1,
            )
            if (row.detail.isNotBlank()) {
                Text(
                    text = row.detail,
                    style = TextStyle(
                        fontSize = 10.sp,
                        color = c.onSurfaceVariant,
                    ),
                    maxLines = 1,
                )
            }
        }
        if (row.actionWord.isNotBlank()) {
            Spacer(GlanceModifier.width(6.dp))
            ActionPill(text = row.actionWord, tone = row.actionTone)
        }
    }
}

/**
 * 4×2 小组件接收器（类名固定，不可改名）。
 */
class CheckinLargeGlanceReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = CheckinLargeGlanceWidget()
}
