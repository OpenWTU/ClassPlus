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
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.padding

/**
 * 签到卡（2×2）—— 「此刻要不要动手」。
 *
 * ## 这是一个按钮，不是一张卡
 *
 * ```
 *   action（满幅主色）        done（浅容器）         idle（纯裸底）
 * ┌────────────────┐      ┌────────────────┐    ┌────────────────┐
 * │     12  分     │      │    21:25       │    │    14:30       │
 * │   12:35 截止    │      │    待签退       │    │    开签        │
 * │                │      │                │    │                │
 * │ ┌────────────┐ │      │ ┌────────────┐ │    │ ┌────────────┐ │
 * │ │    签到     │ │      │ │    查看     │ │    │ │    查看     │ │
 * │ └────────────┘ │      │ └────────────┘ │    │ └────────────┘ │
 * └────────────────┘      └────────────────┘    └────────────────┘
 * ```
 *
 * 三态**几何完全相同**，只有配色分档。形状不变意味着用户不需要重新
 * 认位置 —— 变的是"这块区域有没有颜色"，而余光最先捕捉的就是这个。
 *
 * ## 为什么满幅主色
 *
 * 上一版把「行动」做成 86×20dp 的浅蓝胶囊（`primaryContainer`，
 * 饱和度 6%），在 110dp 见方里只占 14% 面积。它在桌面壁纸上和一块
 * 白底没有区别 —— 不是「不够醒目」，是**根本没在喊**。
 *
 * 现在 `primary` 铺满整卡：面积 ×7，饱和度 6% → 100%。
 *
 * ## 只用 7 个字段
 *
 * `focusValue / focusUnit / smallNote / actionLabel / smallTone /
 * actionLink` + 深链。其余一律不渲染：
 *
 * | 砍掉 | 理由 |
 * |---|---|
 * | `status` 胶囊 | 与 `actionLabel` 重复，且胶囊在 84dp 里要 56dp |
 * | `focusLabel`（「还剩」） | 第三段冗余，数值本身带语境 |
 * | `title / detail / period / timeText` | 84dp 装不下，且不改变「要不要动」的答案 |
 * | `progress / barVisible` | 画的是「课进度」，用户问的是「还有多久动手」，两个量不相关 |
 * | `smallMeta / contextText` | 与 `smallNote` 三重重复 |
 * | `dayLines` | 2×2 不是课表 |
 */
class CheckinSmallGlanceWidget : GlanceAppWidget() {

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val snapshot = WidgetData.read(context)
        provideContent {
            GlanceTheme(colors = widgetColorProviders) {
                SmallCard(context, snapshot)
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

/**
 * 竖直预算（140dp 卡，上下各 12dp → 可用 116dp）：
 *
 * ```
 * R1  WidgetMetric    30sp/Bold + 12sp/Medium    34dp
 *     VSpace(5)                                  5dp
 * R2  WidgetCaption   10sp                      14dp
 *     Spacer(defaultWeight)       ← 吸收 19dp（110dp 卡时压到 12dp）
 * R3  WidgetCta       44dp / 13sp/Bold          44dp
 * ```
 *
 * 110dp 的最坏情况**不需要第二套布局**：R1 恒 30sp、R3 恒 44dp，
 * 中间那条 `defaultWeight` 自己收缩，仍然成立。
 */
@Composable
private fun SmallCard(context: Context, snapshot: WidgetData.Snapshot?) {
    val tone = toneOf(snapshot?.smallTone)
    val roles = toneRoles(tone)
    Box(
        modifier = GlanceModifier
            .fillMaxSize()
            .background(roles.surface)
            /*
              整卡一个点击目标：≥110dp 见方，远超 48dp 触控下限。
              所以卡内不需要第二个按钮 —— 下面那块 CTA 只作视觉收口。
            */
            .clickable(CheckinSmallGlanceWidget.open(snapshot?.actionLink ?: "/checkin")),
    ) {
        Column(
            modifier = GlanceModifier
                .fillMaxSize()
                .padding(horizontal = 14.dp, vertical = 12.dp),
        ) {
            WidgetMetric(
                value = snapshot?.focusValue.orEmpty().ifBlank {
                    context.getString(R.string.widget_status_placeholder)
                },
                unit = snapshot?.focusUnit.orEmpty(),
                color = roles.on,
            )

            VSpace(5)

            WidgetCaption(
                text = snapshot?.smallNote.orEmpty().ifBlank {
                    context.getString(R.string.widget_small_note_placeholder)
                },
                color = roles.muted,
            )

            Spacer(GlanceModifier.defaultWeight())

            WidgetCta(
                label = snapshot?.actionLabel.orEmpty().ifBlank {
                    context.getString(R.string.widget_small_action_placeholder)
                },
                roles = roles,
                onClickLink = snapshot?.actionLink ?: "/checkin",
            )
        }
    }
}

/**
 * 接收器。
 *
 * ⚠️ receiver 类名决定组件身份：改名等于换组件，桌面上的旧实例会失效。
 * 这个类名从现在起固定，不要再改。
 */
class CheckinSmallGlanceReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = CheckinSmallGlanceWidget()
}
