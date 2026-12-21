package cn.lizishuo.classplus

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.action.clickable
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider

/**
 * ClassPlus 桌面小组件现代 Bento 视觉构件库（Glance 1.2 + Material 3）。
 *
 * 抛弃旧版零圆角纯色块设计，统一使用 Glance 原生 `cornerRadius`、语义胶囊徽章、
 * 圆角状态竖条、分层容器表面与快捷直达药丸，零手写 XML drawable / RemoteViews。
 */
enum class Tone { Action, Late, Done, Idle }

fun toneOf(raw: String?): Tone = when (raw) {
    "action" -> Tone.Action
    "late" -> Tone.Late
    "done" -> Tone.Done
    else -> Tone.Idle
}

/** 单一语义档位对应的完整色彩角色表 */
data class ToneRoles(
    val surface: ColorProvider,
    val on: ColorProvider,
    val muted: ColorProvider,
    val pillBg: ColorProvider,
    val pillFg: ColorProvider,
    val ctaSurface: ColorProvider,
    val ctaOn: ColorProvider,
    val dot: ColorProvider,
)

@Composable
fun toneRoles(tone: Tone): ToneRoles {
    val c = GlanceTheme.colors
    return when (tone) {
        Tone.Action -> ToneRoles(
            surface = c.primary,
            on = c.onPrimary,
            muted = c.primaryContainer,
            pillBg = c.primaryContainer,
            pillFg = c.onPrimaryContainer,
            ctaSurface = c.onPrimary,
            ctaOn = c.primary,
            dot = c.primaryContainer,
        )
        Tone.Late -> ToneRoles(
            surface = c.error,
            on = c.onError,
            muted = c.errorContainer,
            pillBg = c.errorContainer,
            pillFg = c.onErrorContainer,
            ctaSurface = c.onError,
            ctaOn = c.error,
            dot = c.errorContainer,
        )
        Tone.Done -> ToneRoles(
            surface = c.secondaryContainer,
            on = c.onSecondaryContainer,
            muted = c.secondary,
            pillBg = c.secondary,
            pillFg = c.onSecondary,
            ctaSurface = c.secondary,
            ctaOn = c.onSecondary,
            dot = c.secondary,
        )
        Tone.Idle -> ToneRoles(
            surface = c.surface,
            on = c.onSurface,
            muted = c.onSurfaceVariant,
            pillBg = c.surfaceVariant,
            pillFg = c.onSurfaceVariant,
            ctaSurface = c.primaryContainer,
            ctaOn = c.onPrimaryContainer,
            dot = c.outline,
        )
    }
}

/** 圆角语义状态胶囊 */
@Composable
fun StatusPill(
    text: String,
    bg: ColorProvider,
    fg: ColorProvider,
    fontSizeSp: Int = 10,
) {
    if (text.isBlank()) return
    Box(
        modifier = GlanceModifier
            .cornerRadius(999.dp)
            .background(bg)
            .padding(horizontal = 8.dp, vertical = 3.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            style = TextStyle(
                fontSize = fontSizeSp.sp,
                fontWeight = FontWeight.Bold,
                color = fg,
            ),
            maxLines = 1,
        )
    }
}

/** 圆形状态呼吸指示点 */
@Composable
fun StatusDot(color: ColorProvider, sizeDp: Int = 7) {
    Box(
        modifier = GlanceModifier
            .size(sizeDp.dp)
            .cornerRadius(999.dp)
            .background(color),
    ) {}
}

/** 2×2 居中大号指标数字 + 计量单位 */
@Composable
fun WidgetMetric(value: String, unit: String, color: ColorProvider, size: Int = 32) {
    if (value.isBlank()) return
    Row(
        modifier = GlanceModifier.fillMaxWidth(),
        verticalAlignment = Alignment.Bottom,
    ) {
        Spacer(GlanceModifier.defaultWeight())
        Text(
            text = value,
            style = TextStyle(fontSize = size.sp, fontWeight = FontWeight.Bold, color = color),
            maxLines = 1,
        )
        if (unit.isNotBlank()) {
            Spacer(GlanceModifier.width(3.dp))
            Text(
                text = unit,
                style = TextStyle(
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = color,
                ),
                maxLines = 1,
            )
        }
        Spacer(GlanceModifier.defaultWeight())
    }
}

/** 单行说明文案 */
@Composable
fun WidgetCaption(
    text: String,
    color: ColorProvider,
    centered: Boolean = true,
    size: Int = 11,
) {
    if (text.isBlank()) return
    Text(
        text = text,
        modifier = if (centered) GlanceModifier.fillMaxWidth() else GlanceModifier,
        style = TextStyle(
            fontSize = size.sp,
            color = color,
            textAlign = if (centered) TextAlign.Center else TextAlign.Start,
        ),
        maxLines = 1,
    )
}

/** 2×2 底部圆角主操作药丸按钮 */
@Composable
fun WidgetCta(
    label: String,
    roles: ToneRoles,
    onClickLink: String,
    modifier: GlanceModifier = GlanceModifier.fillMaxWidth(),
) {
    Box(
        modifier = modifier
            .height(36.dp)
            .cornerRadius(12.dp)
            .background(roles.ctaSurface)
            .clickable(CheckinSmallGlanceWidget.open(onClickLink))
            .padding(horizontal = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            style = TextStyle(
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                color = roles.ctaOn,
                textAlign = TextAlign.Center,
            ),
            maxLines = 1,
        )
    }
}

/** 竖向留白 */
@Composable
fun VSpace(dp: Int) {
    Spacer(GlanceModifier.height(dp.dp))
}

/** 4×2 日程行左侧圆角状态色条 */
@Composable
fun TrackMark(color: ColorProvider, heightDp: Int = 18) {
    Box(
        GlanceModifier
            .width(3.5.dp)
            .height(heightDp.dp)
            .cornerRadius(999.dp)
            .background(color),
    ) {}
}

/** 行首类型微标（如「签」），带 6dp 圆角 */
@Composable
fun RowTag(text: String, tone: String) {
    if (text.isBlank()) return
    val c = GlanceTheme.colors
    val bg: ColorProvider = when (tone) {
        "action" -> c.primary
        "late" -> c.error
        "done" -> c.secondary
        else -> c.outline
    }
    val fg: ColorProvider = when (tone) {
        "action" -> c.onPrimary
        "late" -> c.onError
        "done" -> c.onSecondary
        else -> c.surface
    }
    Box(
        modifier = GlanceModifier
            .cornerRadius(6.dp)
            .background(bg)
            .padding(horizontal = 4.dp, vertical = 1.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            style = TextStyle(
                fontSize = 9.sp,
                fontWeight = FontWeight.Bold,
                color = fg,
            ),
            maxLines = 1,
        )
    }
}

/** 行尾语义动作胶囊（签到 / 迟到 / 签退 / 已签） */
@Composable
fun ActionPill(text: String, tone: String) {
    if (text.isBlank()) return
    val c = GlanceTheme.colors
    val (bg, fg) = when (tone) {
        "action" -> c.primary to c.onPrimary
        "late" -> c.error to c.onError
        "done" -> c.secondaryContainer to c.onSecondaryContainer
        else -> c.surfaceVariant to c.onSurfaceVariant
    }
    StatusPill(text = text, bg = bg, fg = fg, fontSizeSp = 10)
}

/** 底部快捷跳转微药丸（课表 / 待办 / 通知） */
@Composable
fun QuickChip(label: String, link: String) {
    val c = GlanceTheme.colors
    Box(
        modifier = GlanceModifier
            .cornerRadius(999.dp)
            .background(c.surfaceVariant)
            .clickable(CheckinSmallGlanceWidget.open(link))
            .padding(horizontal = 8.dp, vertical = 3.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            style = TextStyle(
                fontSize = 10.sp,
                fontWeight = FontWeight.Medium,
                color = c.onSurfaceVariant,
            ),
            maxLines = 1,
        )
    }
}

/** 1dp 全宽分隔线 */
@Composable
fun HairLine(color: ColorProvider) {
    Box(GlanceModifier.fillMaxWidth().height(1.dp).background(color)) {}
}
