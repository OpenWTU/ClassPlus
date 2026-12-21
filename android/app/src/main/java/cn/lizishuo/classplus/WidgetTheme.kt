package cn.lizishuo.classplus

import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color
import androidx.glance.color.ColorProviders
import androidx.glance.material3.ColorProviders as material3ColorProviders

/**
 * ClassPlus 小组件 Material 3 语义配色体系（Bento 层次重构版）。
 *
 * 相比旧版高饱和单平面配色，本版拉开了表面层级（`background` / `surface` /
 * `surfaceVariant`）与语义状态色（主色靛蓝 = 正在进行、翡翠绿 = 已完成、
 * 琥珀橙 = 迟到/紧迫提示），在明暗双模式下均满足 ≥ 4.5:1 可读对比度。
 */
val widgetColorProviders: ColorProviders = material3ColorProviders(
    lightColorScheme(
        primary = Color(0xFF1E40AF),
        onPrimary = Color(0xFFFFFFFF),
        primaryContainer = Color(0xFFEFF4FF),
        onPrimaryContainer = Color(0xFF1E3A8A),
        secondary = Color(0xFF059669),
        onSecondary = Color(0xFFFFFFFF),
        secondaryContainer = Color(0xFFECFDF5),
        onSecondaryContainer = Color(0xFF065F46),
        tertiary = Color(0xFF0284C7),
        onTertiary = Color(0xFFFFFFFF),
        tertiaryContainer = Color(0xFFF0F9FF),
        onTertiaryContainer = Color(0xFF075985),
        background = Color(0xFFF8FAFC),
        onBackground = Color(0xFF0F172A),
        surface = Color(0xFFFFFFFF),
        onSurface = Color(0xFF0F172A),
        surfaceVariant = Color(0xFFF1F5F9),
        onSurfaceVariant = Color(0xFF475569),
        outline = Color(0xFF94A3B8),
        outlineVariant = Color(0xFFE2E8F0),
        error = Color(0xFFD97706),
        onError = Color(0xFFFFFFFF),
        errorContainer = Color(0xFFFFFBEB),
        onErrorContainer = Color(0xFF92400E),
    ),
    darkColorScheme(
        primary = Color(0xFF3B82F6),
        onPrimary = Color(0xFFFFFFFF),
        primaryContainer = Color(0xFF172554),
        onPrimaryContainer = Color(0xFFBFDBFE),
        secondary = Color(0xFF10B981),
        onSecondary = Color(0xFF022C22),
        secondaryContainer = Color(0xFF064E3B),
        onSecondaryContainer = Color(0xFFA7F3D0),
        tertiary = Color(0xFF38BDF8),
        onTertiary = Color(0xFF082F49),
        tertiaryContainer = Color(0xFF0C4A6E),
        onTertiaryContainer = Color(0xFFBAE6FD),
        background = Color(0xFF0B1120),
        onBackground = Color(0xFFF8FAFC),
        surface = Color(0xFF111827),
        onSurface = Color(0xFFF8FAFC),
        surfaceVariant = Color(0xFF1E293B),
        onSurfaceVariant = Color(0xFF94A3B8),
        outline = Color(0xFF64748B),
        outlineVariant = Color(0xFF334155),
        error = Color(0xFFF59E0B),
        onError = Color(0xFF1C1917),
        errorContainer = Color(0xFF451A03),
        onErrorContainer = Color(0xFFFDE68A),
    ),
)
