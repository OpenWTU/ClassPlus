package cn.lizishuo.classplus

import android.content.Intent
import android.net.Uri

/**
 * 深链路由与站内信任域判定（纯逻辑，不持有 Activity 引用）。
 *
 * 负责将 `classplus://open?path=...`、`https://<host>/app/...` 或通知 `open_path`
 * 收敛为严格的站内相对 URL，防止开放重定向或恶意协议注入。
 */
internal object DeepLinkRouter {

    fun isTrustedHost(host: String, inAppHosts: Set<String>): Boolean =
        inAppHosts.any { host == it || host.endsWith(".$it") }

    fun isSsoHost(host: String, ssoHosts: Set<String>): Boolean =
        ssoHosts.any { host == it || host.endsWith(".$it") }

    fun pathFromDeepLink(uri: Uri?, inAppHosts: Set<String>): String? {
        if (uri == null) return null
        return when {
            uri.scheme == "classplus" -> {
                val raw = uri.getQueryParameter("path")?.trim().orEmpty()
                raw.ifBlank { null }
            }
            uri.scheme == "https" && inAppHosts.contains(uri.host.orEmpty()) -> {
                val full = uri.path.orEmpty()
                val inner = full.removePrefix("/app")
                if (inner.isEmpty()) "/" else inner
            }
            else -> null
        }
    }

    fun targetUrl(
        from: Intent?,
        baseUrl: String,
        extraOpenPath: String,
        inAppHosts: Set<String>,
    ): String {
        val deepPath = pathFromDeepLink(from?.data, inAppHosts)
        val raw = deepPath ?: from?.getStringExtra(extraOpenPath)?.trim().orEmpty()
        if (raw.isEmpty()) return baseUrl

        val safe = raw.filter { it.code in 0x21..0x7E || it.code > 0x7F }.trim()
        val looksRelative = safe.startsWith("/") &&
            !safe.startsWith("//") &&
            !safe.contains("://")
        if (!looksRelative) return baseUrl
        return baseUrl.trimEnd('/') + safe
    }
}
