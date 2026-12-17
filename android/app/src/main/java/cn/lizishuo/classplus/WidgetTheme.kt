package cn.lizishuo.classplus

import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color
import androidx.glance.color.ColorProviders
import androidx.glance.material3.ColorProviders as material3ColorProviders

/**
 * 两个小组件共用的 Material 3 主题。
 *
 * ## 为什么不再逐个写颜色
 *
 * 之前每个视图都挂一个 `@color/widget_*`，两个组件加起来 29 个色值 +
 * 18 个手写 shape drawable。改一次配色要动三处，而且蓝色、青色、中性灰
 * 之间没有语义关系 —— 全是"这个位置用什么颜色"的一次性答案。
 *
 * 现在只声明一套 **Material 3 语义角色**（`primary` / `onSurface` /
 * `tertiary` / `surfaceVariant` …），视图只写角色名。换品牌色只改这里。
 *
 * ## 为什么不只手写一套
 *
 * M3 的每个角色都有明暗两套取值，`ColorProviders(light, dark)` 让系统
 * 自己选。声明一次，深色模式不用再维护一份 `values-night/colors.xml`。
 *
 * ## 为什么用 `lightColorScheme()` 而不是自己 new ColorScheme
 *
 * 它有完整的默认取值：我们只需要覆写品牌色和几个表面色，
 * 剩下的 `error` / `outline` / 各种 container 自动就是规范值。
 * 自己拼 27 个字段只会拼错。
 */
val widgetColorProviders: ColorProviders = material3ColorProviders(
    lightColorScheme(
        primary = Color(0xFF1D4ED8),
        onPrimary = Color(0xFFFFFFFF),
        primaryContainer = Color(0xFFE8F0FE),
        onPrimaryContainer = Color(0xFF1B3FA8),
        secondary = Color(0xFF0F766E),
        onSecondary = Color(0xFFFFFFFF),
        secondaryContainer = Color(0xFFE7F6EC),
        onSecondaryContainer = Color(0xFF14532D),
        tertiary = Color(0xFF0D9488),
        onTertiary = Color(0xFFFFFFFF),
        tertiaryContainer = Color(0xFFE6F7F5),
        onTertiaryContainer = Color(0xFF115E59),
        background = Color(0xFFFFFFFF),
        onBackground = Color(0xFF0F172A),
        surface = Color(0xFFFFFFFF),
        onSurface = Color(0xFF0F172A),
        surfaceVariant = Color(0xFFDBE7FA),
        onSurfaceVariant = Color(0xFF475569),
        outline = Color(0xFFCBD5E1),
        outlineVariant = Color(0xFFE2E8F0),
        error = Color(0xFFB45309),
        errorContainer = Color(0xFFFEF3E2),
        onErrorContainer = Color(0xFF7C2D12),
    ),
    darkColorScheme(
        primary = Color(0xFF60A5FA),
        onPrimary = Color(0xFF0B1220),
        primaryContainer = Color(0xFF1E3A8A),
        onPrimaryContainer = Color(0xFFBFDBFE),
        secondary = Color(0xFF5EEAD4),
        onSecondary = Color(0xFF04211D),
        secondaryContainer = Color(0xFF14532D),
        onSecondaryContainer = Color(0xFFBBF7D0),
        tertiary = Color(0xFF2DD4BF),
        onTertiary = Color(0xFF04211D),
        tertiaryContainer = Color(0xFF134E4A),
        onTertiaryContainer = Color(0xFF99F6E4),
        background = Color(0xFF131A23),
        onBackground = Color(0xFFF1F5F9),
        surface = Color(0xFF131A23),
        onSurface = Color(0xFFF1F5F9),
        surfaceVariant = Color(0xFF2F4055),
        onSurfaceVariant = Color(0xFFB6C2D1),
        outline = Color(0xFF3E4C5F),
        outlineVariant = Color(0xFF2B3846),
        error = Color(0xFFFBBF24),
        errorContainer = Color(0xFF7C2D12),
        onErrorContainer = Color(0xFFFED7AA),
    ),
)
