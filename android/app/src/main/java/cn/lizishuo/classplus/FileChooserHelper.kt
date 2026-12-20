package cn.lizishuo.classplus

import android.webkit.WebChromeClient

/**
 * WebView 文件选择请求的纯判定工具。
 *
 * 判断 `<input type="file">` 是否仅接受图片类型，从而决定走系统 Photo Picker
 * 还是通用文档选择器（混合类型如 PDF + 图片必须走通用选择器，否则非图片文件不可见）。
 */
internal object FileChooserHelper {

    private val IMAGE_EXTS = setOf(".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic", ".heif")

    fun isImageOnlyRequest(params: WebChromeClient.FileChooserParams): Boolean {
        val types = try {
            params.acceptTypes?.filter { it.isNotBlank() } ?: emptyList()
        } catch (_: Exception) {
            emptyList()
        }
        if (types.isEmpty()) return false

        return types.all { raw ->
            val t = raw.trim().lowercase()
            t == "image/*" || t.startsWith("image/") || IMAGE_EXTS.any { t.endsWith(it) }
        }
    }
}
