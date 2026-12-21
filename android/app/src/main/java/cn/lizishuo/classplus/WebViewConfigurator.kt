package cn.lizishuo.classplus

import android.annotation.SuppressLint
import android.webkit.CookieManager
import android.webkit.WebView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature

/**
 * WebView 安全设置与 UA 配置器（从 `MainActivity` 抽离的独立职责模块）。
 *
 * 负责统一开启前端所需的 DOM 存储与地理定位能力，严格关闭本地文件访问
 * （`allowFileAccess = false`）与系统算法暗化，并追加不含版本号的稳定 UA 标记，
 * 避免升级后触发前端设备指纹重算。
 */
internal object WebViewConfigurator {

    @SuppressLint("SetJavaScriptEnabled")
    fun applySafeSettings(webView: WebView) {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.setSupportZoom(false)
        settings.builtInZoomControls = false
        settings.loadWithOverviewMode = true
        settings.useWideViewPort = true
        settings.javaScriptCanOpenWindowsAutomatically = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = true
        settings.setGeolocationEnabled(true)
        // UA 末尾追加标记供网页识别 App；绝不带版本号，避免每次升级触发设备风控误报
        settings.userAgentString = settings.userAgentString + " ClassPlusApp/1.0"

        CookieManager.getInstance().setAcceptCookie(true)

        // 关掉系统算法暗化：前端已完整实现 .dark 暗色主题，二次反色会导致色偏
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, false)
        }
    }
}
