package cn.lizishuo.classplus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * `DeepLinkRouter` 与 `NotificationSpec` 的纯 JVM 单元测试。
 *
 * 重点回归站内信任域（`IN_APP_HOSTS`）与统一认证域（`SSO_NAV_HOSTS`）的边界匹配，
 * 防止后缀仿冒域名误判为可信页面并获取 WebView JsBridge 权限。
 */
class DeepLinkRouterTest {

    @Test
    fun `isTrustedHost matches exact host and subdomains only`() {
        val allowed = setOf("classplus.example.edu")

        assertTrue(DeepLinkRouter.isTrustedHost("classplus.example.edu", allowed))
        assertTrue(DeepLinkRouter.isTrustedHost("sub.classplus.example.edu", allowed))

        // 严禁后缀拼接绕过（如 evilclassplus.example.edu）
        assertFalse(DeepLinkRouter.isTrustedHost("evilclassplus.example.edu", allowed))
        assertFalse(DeepLinkRouter.isTrustedHost("example.edu", allowed))
        assertFalse(DeepLinkRouter.isTrustedHost("", allowed))
    }

    @Test
    fun `isSsoHost isolates IdP host from in-app hosts`() {
        val ssoHosts = setOf("sso.example.edu")

        assertTrue(DeepLinkRouter.isSsoHost("sso.example.edu", ssoHosts))
        assertTrue(DeepLinkRouter.isSsoHost("auth.sso.example.edu", ssoHosts))
        assertFalse(DeepLinkRouter.isSsoHost("fakesso.example.edu", ssoHosts))
        assertFalse(DeepLinkRouter.isSsoHost("classplus.example.edu", ssoHosts))
    }

    @Test
    fun `notificationSpec preserves safe defaults`() {
        val spec = NotificationSpec(
            id = 1001,
            channel = "checkin",
            title = "签到提醒",
            text = "高等数学签到即将开始",
            link = "/checkin",
        )

        assertEquals(1001, spec.id)
        assertEquals("/checkin", spec.link)
        assertFalse(spec.ongoing)
        assertTrue(spec.onlyAlertOnce)
        assertFalse(spec.requestPromoted)
        assertTrue(spec.actions.isEmpty())
    }
}
