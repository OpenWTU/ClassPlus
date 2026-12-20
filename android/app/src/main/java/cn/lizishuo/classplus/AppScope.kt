package cn.lizishuo.classplus

import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/**
 * 应用级结构化协程作用域。
 *
 * 替代散落在 `MainActivity`、`JsBridge`、`UpdateChecker`、`RealtimeClient` 中的
 * 裸 `Thread { runBlocking { ... } }.start()`：
 *   · 复用协程 IO 线程池，避免频繁创建销毁系统线程
 *   · 统一 `SupervisorJob` + 异常兜底，单个后台任务异常不会连带取消其他任务或导致进程崩溃
 *   · 返回可取消的 `Job`，便于页面销毁或连接关闭时及时回收
 */
object AppScope {
    private val exceptionHandler = CoroutineExceptionHandler { _, _ ->
        // 单个异步任务内部已通过 WorkerLog 记录上下文，这里兜底防止未捕获异常杀进程
    }

    val io: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO + exceptionHandler)
}
