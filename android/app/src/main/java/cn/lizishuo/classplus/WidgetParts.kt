package cn.lizishuo.classplus

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.Button
import androidx.glance.ButtonDefaults
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider

/**
 * 两款小组件共用的积木。
 *
 * ## 这一版和上一版的根本区别
 *
 * 上一版是「两个组件共享一套骨架，只是尺寸不同」—— 结果桌面放两个，
 * 看到的是两份结构相同的签到卡。这一版两个组件的骨架**完全不同**：
 *
 *   · 2×2 是**按钮**：满幅色块 + 一个大数字 + 一个动作块，零结构
 *   · 4×2 是**表**：三行课程 + 时间轴色标 + 底部收口，强结构
 *
 * 所以这个文件里只放**最小的共用词汇**：一个三值枚举、一张配色表、
 * 四个原子（数字 / 说明 / 动作块 / 色标），不提供任何骨架。
 *
 * ## 没有的东西
 *
 * 无圆角、无阴影、无渐变、无自定义绘制、无图标、无内嵌图片。
 * 全部是 `Box / Row / Column / Spacer / Text / Button`
 * 加 Material 3 语义色 —— 这是 Android 小组件的天花板。
 */

/**
 * 三档视觉强度。一个 tone 只回答「该不该动手」。
 *
 * 上一版有 `tone` 和 `smallTone` 两个字段，`toneOf()` 里做双层 fallback、
 * 还靠 `tone.contains("迟到")` 这种**中文子串匹配**判断业务相位 ——
 * 服务端把「迟到签到」改成「迟到」，规则就静默失效，而且结果取决于
 * `when` 分支的书写顺序。
 *
 * 现在服务端只下一个 `smallTone`（action / done / idle），客户端只做三值映射。
 */
enum class Tone { Action, Done, Idle }

fun toneOf(raw: String?): Tone = when (raw) {
    "action" -> Tone.Action
    "done" -> Tone.Done
    else -> Tone.Idle
}

/** 一个 tone 对应的五个颜色角色。视图只写角色名，不写十六进制 */
data class ToneRoles(
    /** 卡底色 */
    val surface: ColorProvider,
    /** 主文字（大数字 / 焦点课程名） */
    val on: ColorProvider,
    /** 弱文字（语境句 / 时刻 / 统计） */
    val muted: ColorProvider,
    /** 动作块底色 */
    val ctaSurface: ColorProvider,
    /** 动作块文字 */
    val ctaOn: ColorProvider,
)

/**
 * tone → 角色。整份配色阶梯只有这一个函数。
 *
 * | tone   | 卡底                 | 动作块                               | 相对强度 |
 * |--------|----------------------|--------------------------------------|----------|
 * | Action | `primary` 实心饱和    | 反相：`onPrimary` 底 / `primary` 字    | 最高     |
 * | Done   | `secondaryContainer` | 反相：`onSecondaryContainer` 底        | 中       |
 * | Idle   | `surface` 纯裸底      | `surfaceVariant` / `onSurfaceVariant` | 最低     |
 *
 * 三档的亮度差是刻意的：眼睛在余光里判断的是「这块区域有没有颜色」，
 * 而不是读文字。所以 Action 必须是**饱和实心**，Idle 必须是**纯裸底**。
 */
@Composable
fun toneRoles(tone: Tone): ToneRoles {
    val c = GlanceTheme.colors
    return when (tone) {
        Tone.Action -> ToneRoles(
            surface = c.primary,
            on = c.onPrimary,
            muted = c.onPrimary,
            /* 满幅主色里的动作块用反相：整块最亮的区域就是「这里能按」 */
            ctaSurface = c.onPrimary,
            ctaOn = c.primary,
        )
        Tone.Done -> ToneRoles(
            surface = c.secondaryContainer,
            on = c.onSecondaryContainer,
            muted = c.onSecondaryContainer,
            ctaSurface = c.onSecondaryContainer,
            ctaOn = c.secondaryContainer,
        )
        Tone.Idle -> ToneRoles(
            surface = c.surface,
            on = c.onSurface,
            muted = c.onSurfaceVariant,
            ctaSurface = c.surfaceVariant,
            ctaOn = c.onSurfaceVariant,
        )
    }
}

/**
 * 主数字：大字号 Bold + 小字号 Medium，底部对齐，整体居中。
 *
 * 居中用两个 `defaultWeight` Spacer 夹住，而不是 `TextAlign` ——
 * `maxLines = 1` 截断时省略号仍然贴着中轴收，不会突然跳回左边。
 *
 * 为什么居中而不是左对齐：左对齐要求下面那行 10sp 语境句对齐同一个左边，
 * 于是 30sp 和 10sp 共用一条轴线 —— 数字越大，小字越像飘在外面。
 */
@Composable
fun WidgetMetric(value: String, unit: String, color: ColorProvider, size: Int = 30) {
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

/**
 * 单行说明文字（10sp）。
 *
 * `centered` 除了铺满宽度还要真的设 `textAlign` —— 只加 `fillMaxWidth()`
 * 文字仍然贴左边，那只是把容器撑宽了。
 */
@Composable
fun WidgetCaption(
    text: String,
    color: ColorProvider,
    centered: Boolean = true,
    size: Int = 10,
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

/**
 * 动作块。**2×2 专用** —— 4×2 不画按钮。
 *
 * 为什么 4×2 不给按钮：2×2 已经是满幅按钮，4×2 再画一个 `Button`
 * 就是精确重复；而且 26dp 的行高塞不下 44dp 的按钮，硬塞会把右栏
 * 拽回来，回到「两个组件同构」的老问题。
 */
@Composable
fun WidgetCta(
    label: String,
    roles: ToneRoles,
    onClickLink: String,
    modifier: GlanceModifier = GlanceModifier.fillMaxWidth(),
) {
    Button(
        text = label,
        onClick = CheckinSmallGlanceWidget.open(onClickLink),
        modifier = modifier,
        enabled = true,
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Bold),
        colors = ButtonDefaults.buttonColors(
            backgroundColor = roles.ctaSurface,
            contentColor = roles.ctaOn,
        ),
    )
}

/** 竖向留白。Glance 没有 margin，间距只能靠定高 Spacer */
@Composable
fun VSpace(dp: Int) {
    Spacer(GlanceModifier.height(dp.dp))
}

/**
 * 时间轴色标：3 × 16dp 实心块，无圆角。
 *
 * 取代上一版在课程名后面拼「· 已上 / · 下一节」的文本后缀：
 *
 *   1. **宽度**：`· 下一节` 是 5 个汉字宽 = 60dp，直接把课程名从 12 字挤到 7 字；
 *   2. **重复**：三行都带后缀时，每个后缀都在削弱另外两个后缀；
 *   3. **可读性**：10–12sp 的中文附标几乎不可扫读，而 3dp 色块在余光里就能分。
 *
 * 颜色比文字快一个数量级。
 */
@Composable
fun TrackMark(color: ColorProvider) {
    Box(GlanceModifier.width(3.dp).height(16.dp).background(color)) {}
}

/**
 * 行首标签：单字，实心小方块。
 *
 * ## 为什么标签而不是颜色
 *
 * 时间轴上的颜色已经在回答「现在 / 已过去」（主色 / 最弱档）。
 * 如果让它再兼职区分「这是签到还是课程」，一个颜色就要回答两个问题，
 * 两件事就都答不清。标签是第二个维度，和颜色正交。
 *
 * ## 为什么放在时间前面
 *
 * 扫读顺序是「先看是什么，再看几点」。标签在最左侧，和色标一起构成
 * 行首的固定锚点；放在名字后面就变成「读完了才知道是什么」。
 */
@Composable
fun RowTag(text: String, tone: String) {
    if (text.isBlank()) return
    val c = GlanceTheme.colors
    val bg: ColorProvider = when (tone) {
        "action" -> c.primary
        "late" -> c.error
        "done" -> c.secondary
        /*
          idle 不用 `surfaceVariant` —— 那是"最弱的底色"，标签在上面
          几乎看不见（真机截图确认过）。用 `outline` 保证可辨识，
          同时仍不抢主色（主色留给"现在该动手"）。
        */
        else -> c.outline
    }
    val fg: ColorProvider = when (tone) {
        "action" -> c.onPrimary
        "late" -> c.onPrimary
        "done" -> c.onSecondary
        else -> c.surface
    }
    Box(
        modifier = GlanceModifier
            .background(bg)
            .padding(horizontal = 3.dp, vertical = 1.dp),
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

/** 1dp 全宽分隔线（没有描边能力，只能用实心块） */
@Composable
fun HairLine(color: ColorProvider) {
    Box(GlanceModifier.fillMaxWidth().height(1.dp).background(color)) {}
}
