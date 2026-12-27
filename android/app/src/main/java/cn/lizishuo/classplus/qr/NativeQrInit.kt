package cn.lizishuo.classplus.qr

import android.content.Context
import com.king.wechat.qrcode.WeChatQRCodeDetector
import org.opencv.OpenCV

/**
 * 原生 WeChatQRCode 套件初始化：OpenCV 本地库 + 模型解压。
 * 幂等；只在真正需要原生扫码时调用（Application 不因扫码增加启动开销）。
 */
object NativeQrInit {
    @Volatile private var initialized = false

    @Synchronized
    fun ensure(context: Context) {
        if (initialized) return
        val app = context.applicationContext
        OpenCV.initOpenCV()
        WeChatQRCodeDetector.init(app)
        initialized = true
    }
}
