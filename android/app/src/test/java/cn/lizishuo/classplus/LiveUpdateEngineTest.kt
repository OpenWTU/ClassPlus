package cn.lizishuo.classplus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * `LiveUpdateEngine` 的纯 JVM 单元测试。
 *
 * 覆盖签到全生命周期 6 个相位、多段进度权重、状态栏短文案 ≤ 7 字符硬约束
 * 以及相位跃迁防骚扰提醒判定。
 */
class LiveUpdateEngineTest {

    private val base = 1_700_000_000_000L
    private val min = 60_000L

    private fun sampleWindow(checkedIn: Boolean = false, checkedOut: Boolean = false) =
        LiveUpdateWindow(
            activityTitle = "高等数学Ⅰ",
            openAtMs = base,
            normalEndMs = base + 15 * min,
            lateEndMs = base + 30 * min,
            checkoutOpenMs = base + 90 * min,
            checkoutEndMs = base + 105 * min,
            checkedIn = checkedIn,
            checkedOut = checkedOut,
        )

    @Test
    fun `resolves checkin normal and late phases with bounded short chip`() {
        val normal = LiveUpdateEngine.compute(sampleWindow(), base + 5 * min)
        assertNotNull(normal)
        assertEquals(LiveUpdatePhase.CHECKIN_NORMAL, normal!!.phase)
        assertEquals("签10m", normal.shortCriticalText)
        assertTrue(normal.shortCriticalText.length <= 7)
        assertTrue(normal.requestPromoted)
        assertEquals(listOf(15, 15, 60, 15), normal.segments)

        val late = LiveUpdateEngine.compute(sampleWindow(), base + 20 * min)
        assertNotNull(late)
        assertEquals(LiveUpdatePhase.CHECKIN_LATE, late!!.phase)
        assertEquals("迟10m", late.shortCriticalText)
        assertTrue(late.shortCriticalText.length <= 7)
    }

    @Test
    fun `transitions from in-class to checkout open and expires cleanly`() {
        val inClass = LiveUpdateEngine.compute(sampleWindow(checkedIn = true), base + 50 * min)
        assertNotNull(inClass)
        assertEquals(LiveUpdatePhase.IN_CLASS, inClass!!.phase)
        assertEquals("课40m", inClass.shortCriticalText)

        val checkout = LiveUpdateEngine.compute(sampleWindow(checkedIn = true), base + 95 * min)
        assertNotNull(checkout)
        assertEquals(LiveUpdatePhase.CHECKOUT_OPEN, checkout!!.phase)
        assertEquals("退10m", checkout.shortCriticalText)
        assertEquals("去签退", checkout.actions.first().label)

        val expired = LiveUpdateEngine.compute(sampleWindow(checkedIn = true), base + 120 * min)
        assertNull(expired)
    }

    @Test
    fun `missed checkin after late deadline yields no live model`() {
        // 已过补签截止（base+30m）但签退窗口还没结束（base+105m）：未签到的人不该继续显示补签中
        val missed = LiveUpdateEngine.compute(sampleWindow(checkedIn = false), base + 40 * min)
        assertNull(missed)
    }

    @Test
    fun `alerts only on actionable phase entry and suppresses steady-state ticks`() {
        assertTrue(LiveUpdateEngine.shouldAlert(LiveUpdatePhase.PRE_OPEN, LiveUpdatePhase.CHECKIN_NORMAL))
        assertTrue(LiveUpdateEngine.shouldAlert(LiveUpdatePhase.IN_CLASS, LiveUpdatePhase.CHECKOUT_OPEN))
        assertFalse(LiveUpdateEngine.shouldAlert(LiveUpdatePhase.CHECKIN_NORMAL, LiveUpdatePhase.CHECKIN_NORMAL))
        assertFalse(LiveUpdateEngine.shouldAlert(LiveUpdatePhase.CHECKIN_NORMAL, LiveUpdatePhase.IN_CLASS))
        assertFalse(LiveUpdateEngine.shouldAlert(LiveUpdatePhase.CHECKOUT_OPEN, LiveUpdatePhase.COMPLETED))
    }
}
