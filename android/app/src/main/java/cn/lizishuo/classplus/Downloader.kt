package cn.lizishuo.classplus

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Environment
import org.json.JSONObject

/**
 * 下载（桥与 WebView 共用）。
 *
 * 用系统 `DownloadManager` 而不是自己写流：
 *   · 断网自动重试、通知栏进度、点通知直接打开，都是白送的
 *   · 落到公共「下载」目录，用户能在文件管理器里找到
 */
object Downloader {

    fun enqueue(context: Context, url: String, name: String, reqId: String) {
        val trimmed = url.trim()
        val parsed = runCatching { Uri.parse(trimmed) }.getOrNull()
        val scheme = parsed?.scheme?.lowercase()
        val safeName = sanitize(name.ifBlank { trimmed.substringAfterLast('/').substringBefore('?') })

        // 仅允许 http/https 协议，阻断 file://、content://、javascript: 等非法下载源
        if (parsed == null || (scheme != "http" && scheme != "https")) {
            WorkerLog.add(context, "download 拒绝非法协议 scheme=$scheme")
            emit(context, reqId, false, safeName, "unsupported_scheme")
            return
        }

        try {
            val request = DownloadManager.Request(parsed).apply {
                setTitle(safeName)
                setDescription("ClassPlus 下载")
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, safeName)
                setMimeType(guessMime(safeName))
                addRequestHeader("X-Client", "android-app")
            }
            val dm = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val id = dm.enqueue(request)
            WorkerLog.add(context, "download 入队 id=$id name=$safeName")
            emit(context, reqId, true, safeName, null)
        } catch (e: Exception) {
            WorkerLog.add(context, "download 失败 ${e.message}")
            emit(context, reqId, false, safeName, e.message ?: "error")
        }
    }

    private fun emit(context: Context, reqId: String, ok: Boolean, name: String, error: String?) {
        val payload = JSONObject().apply {
            put("reqId", reqId)
            put("ok", ok)
            put("name", name)
            if (error != null) put("error", error)
        }
        val js = "(function(){try{var h=window.__cpNative&&window.__cpNative.download;" +
            "if(typeof h==='function')h($payload);}catch(e){}})()"
        (context as? MainActivity)?.runOnUiThread {
            (context as? MainActivity)?.hostWebView()?.evaluateJavascript(js, null)
        }
    }

    /** 去掉路径分隔符、控制字符与 .. —— 系统下载器会把它们当成目录层级 */
    private fun sanitize(raw: String): String =
        raw.replace(Regex("[\\r\\n\\t/\\\\]+"), "_")
            .replace("..", "_")
            .trim()
            .take(120)
            .ifBlank { "classplus-download" }

    private fun guessMime(name: String): String = when {
        name.endsWith(".xlsx", ignoreCase = true) -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        name.endsWith(".pdf", ignoreCase = true) -> "application/pdf"
        name.endsWith(".docx", ignoreCase = true) -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        name.endsWith(".zip", ignoreCase = true) -> "application/zip"
        name.endsWith(".apk", ignoreCase = true) -> "application/vnd.android.package-archive"
        else -> "application/octet-stream"
    }
}
