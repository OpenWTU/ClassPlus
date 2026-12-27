package cn.lizishuo.classplus.qr

/**
 * 原生扫码 Activity 与 MainActivity/JsBridge 之间的进程内回调总线。
 *
 * 扫码页持续出结果（连续扫码场景，例如 scan-students），不是一次性的
 * startActivityForResult：每次结果都通过 [onResults] 推给网页，
 * 用户关闭扫码页时再由 ActivityResult 的 closed 事件收尾。
 */
object NativeQrScanHost {
    @Volatile
    var onResults: ((List<String>) -> Unit)? = null

    fun emitResults(texts: List<String>) {
        if (texts.isEmpty()) return
        onResults?.invoke(texts)
    }
}
