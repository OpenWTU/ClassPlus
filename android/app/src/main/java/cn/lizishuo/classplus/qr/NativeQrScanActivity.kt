package cn.lizishuo.classplus.qr

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.graphics.drawable.GradientDrawable
import android.os.SystemClock
import android.view.View
import android.widget.TextView
import com.king.camera.scan.AnalyzeResult
import com.king.camera.scan.CameraScan
import com.king.wechat.qrcode.DecodeResult
import com.king.wechat.qrcode.scanning.WeChatCameraScanActivity
import cn.lizishuo.classplus.R
import java.lang.ref.WeakReference

/**
 * 原生 WeChatQRCode 扫码页。
 *
 * 相机/权限/预览/生命周期/手电/触摸缩放/设备选择全部由
 * jenly1314/WeChatQRCode:wechat-qrcode-scanning + CameraScan 提供；
 * 这里只做：
 *   1. 自定义全屏布局（不限制中央取景，整幅画面都可扫）
 *   2. 把分析结果持续通过 [NativeQrScanHost] 推给网页
 *   3. 关闭按钮与去重节流
 */
class NativeQrScanActivity : WeChatCameraScanActivity() {

    companion object {
        private var current = WeakReference<NativeQrScanActivity>(null)

        /** 由 MainActivity.stopNativeQrScan 在 UI 线程调用 */
        fun finishCurrent() {
            current.get()?.let { activity ->
                if (!activity.isFinishing && !activity.isDestroyed) activity.finish()
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var lastTextsKey: String = ""
    private var lastEmitAt: Long = 0L
    private var analyzeAfterThrottle: Runnable? = null
    private var feedbackView: TextView? = null
    private var feedbackHide: Runnable? = null

    private val feedbackHandler: (String, String) -> Boolean = { kind, message ->
        if (isFinishing || isDestroyed) {
            false
        } else {
            runOnUiThread { showFeedback(kind, message) }
            true
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        NativeQrInit.ensure(applicationContext)
        current = WeakReference(this)
        super.onCreate(savedInstanceState)
        NativeQrScanHost.onFeedback = feedbackHandler
    }

    override fun getLayoutId(): Int = R.layout.activity_native_qr_scan
    override fun getPreviewViewId(): Int = R.id.native_qr_preview
    override fun getFlashlightId(): Int = R.id.native_qr_flash
    override fun getViewfinderViewId(): Int = View.NO_ID

    override fun initUI() {
        super.initUI()
        feedbackView = findViewById(R.id.native_qr_feedback)
        findViewById<View>(R.id.native_qr_close)?.setOnClickListener {
            finish()
        }
        (findViewById<View>(R.id.native_qr_flash) as? TextView)?.apply {
            text = "手电"
        }
    }

    /** 扫码页内的浮层 + 振动（班委批量扫码时网页在后台，靠这里给可见反馈） */
    private fun showFeedback(kind: String, message: String) {
        if (isFinishing || isDestroyed) return
        NativeScanFeedback.vibrate(this, kind)
        val tv = feedbackView ?: return
        val density = resources.displayMetrics.density
        tv.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 26f * density
            setColor(NativeScanFeedback.color(kind))
        }
        tv.text = NativeScanFeedback.text(kind, message)
        feedbackHide?.let { mainHandler.removeCallbacks(it) }
        tv.animate().cancel()
        tv.visibility = View.VISIBLE
        tv.alpha = 0f
        tv.scaleX = 0.92f
        tv.scaleY = 0.92f
        tv.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(130L).start()
        val hide = Runnable {
            if (isFinishing || isDestroyed) return@Runnable
            tv.animate()
                .alpha(0f)
                .scaleX(0.96f)
                .scaleY(0.96f)
                .setDuration(180L)
                .withEndAction { if (!isFinishing) tv.visibility = View.INVISIBLE }
                .start()
        }
        feedbackHide = hide
        mainHandler.postDelayed(hide, 1750L)
    }

    override fun initCameraScan(cameraScan: CameraScan<DecodeResult>) {
        super.initCameraScan(cameraScan)
        // 只读整幅画面；不画中央扫描框，二维码在任意位置都能识别
        cameraScan.setNeedTouchZoom(true)
    }

    override fun onScanResultCallback(result: AnalyzeResult<DecodeResult>) {
        val texts = result.result.texts.filter { it.isNotBlank() }
        if (texts.isEmpty()) {
            cameraScan?.setAnalyzeImage(true)
            return
        }
        val key = texts.joinToString("\n")
        val now = SystemClock.elapsedRealtime()
        if (key != lastTextsKey || now - lastEmitAt >= 1200L) {
            lastTextsKey = key
            lastEmitAt = now
            NativeQrScanHost.emitResults(texts)
        }
        // 节流 220ms：给 JS/页面响应时间，也避免每帧重复回调
        cameraScan?.setAnalyzeImage(false)
        analyzeAfterThrottle?.let { mainHandler.removeCallbacks(it) }
        val resume = Runnable {
            if (!isFinishing && !isDestroyed) cameraScan?.setAnalyzeImage(true)
        }
        analyzeAfterThrottle = resume
        mainHandler.postDelayed(resume, 220L)
    }

    override fun onDestroy() {
        analyzeAfterThrottle?.let { mainHandler.removeCallbacks(it) }
        feedbackHide?.let { mainHandler.removeCallbacks(it) }
        mainHandler.removeCallbacksAndMessages(null)
        if (NativeQrScanHost.onFeedback === feedbackHandler) {
            NativeQrScanHost.onFeedback = null
        }
        if (current.get() === this) current = WeakReference(null)
        super.onDestroy()
    }
}
