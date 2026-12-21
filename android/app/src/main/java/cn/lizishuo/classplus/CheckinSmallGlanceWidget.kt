package cn.lizishuo.classplus

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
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

/**
 * 2×2 焦点签到小组件（Bento 视觉重构版）。
 *
 * 三段式高辨识布局：
 * 1. 顶部：状态语义胶囊（进行中 / 迟到 / 已完成 / 待机）+ 状态指示点；
 * 2. 中部：超大号焦点指标（倒计时分钟数或下场时刻）+ 单行精简说明；
 * 3. 底部：高对比度圆角 CTA 药丸（点击直达对应签到页）。
 *
 * Receiver 类名 `CheckinSmallGlanceReceiver` 保持稳定，确保桌面已有实例无缝升级。
 */
class CheckinSmallGlanceWidget : GlanceAppWidget() {

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snapshot = WidgetData.read(context)
        provideContent {
            GlanceTheme(colors = widgetColorProviders) {
                SmallBentoCard(context, snapshot)
            }
        }
    }

    companion object {
        /** Key 名必须等于 `MainActivity.EXTRA_OPEN_PATH`，否则点了只会开首页 */
        private val openPathKey = ActionParameters.Key<String>(MainActivity.EXTRA_OPEN_PATH)

        internal fun open(link: String) = actionStartActivity<MainActivity>(
            actionParametersOf(openPathKey to link.ifBlank { "/checkin" }),
        )
    }
}

@Composable
private fun SmallBentoCard(context: Context, snapshot: WidgetData.Snapshot?) {
    val tone = toneOf(snapshot?.smallTone)
    val roles = toneRoles(tone)
    val badgeLabel = when (tone) {
        Tone.Action -> "进行中"
        Tone.Late -> "迟到段"
        Tone.Done -> "已完成"
        Tone.Idle -> "ClassPlus"
    }
    val link = snapshot?.actionLink ?: "/checkin"

    Box(
        modifier = GlanceModifier
            .fillMaxSize()
            .cornerRadius(22.dp)
            .background(roles.surface)
            .clickable(CheckinSmallGlanceWidget.open(link)),
    ) {
        Column(
            modifier = GlanceModifier
                .fillMaxSize()
                .padding(horizontal = 14.dp, vertical = 12.dp),
        ) {
            // 顶部：语义胶囊 + 右侧状态点
            Row(
                modifier = GlanceModifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                StatusPill(
                    text = badgeLabel,
                    bg = roles.pillBg,
                    fg = roles.pillFg,
                    fontSizeSp = 9,
                )
                Spacer(GlanceModifier.defaultWeight())
                StatusDot(color = roles.dot, sizeDp = 7)
            }

            Spacer(GlanceModifier.defaultWeight())

            // 中部：大号核心数值 + 简短语境
            WidgetMetric(
                value = snapshot?.focusValue.orEmpty().ifBlank {
                    context.getString(R.string.widget_status_placeholder)
                },
                unit = snapshot?.focusUnit.orEmpty(),
                color = roles.on,
                size = 30,
            )

            VSpace(4)

            WidgetCaption(
                text = snapshot?.smallNote.orEmpty().ifBlank {
                    context.getString(R.string.widget_small_note_placeholder)
                },
                color = roles.muted,
                size = 11,
            )

            Spacer(GlanceModifier.defaultWeight())

            // 底部：圆角高对比度 CTA 药丸
            WidgetCta(
                label = snapshot?.actionLabel.orEmpty().ifBlank {
                    context.getString(R.string.widget_small_action_placeholder)
                },
                roles = roles,
                onClickLink = link,
            )
        }
    }
}

/**
 * 2×2 小组件接收器（类名固定，不可改名）。
 */
class CheckinSmallGlanceReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = CheckinSmallGlanceWidget()
}
