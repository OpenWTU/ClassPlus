package cn.lizishuo.classplus

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.math.min

/**
 * 实时通知客户端（WebSocket v1 协议）。
 *
 * 重构要点：
 * 1. 用可取消的结构化协程 `Job` + `delay()` 替代裸 `Thread { Thread.sleep(); runBlocking {} }`，
 *    `stop()` 时可立即取消重连等待，无线程泄漏。
 * 2. 移除未使用的死字段 `tokenProvider`。
 */
class RealtimeClient(
    private val context: Context,
    /** 收到任意业务事件后回调 */
    private val onEvent: () -> Unit,
) {
    @Volatile
    private var lastSeq = 0L

    companion object {
        private const val INITIAL_BACKOFF_MS = 3_000L
        private const val MAX_BACKOFF_MS = 60_000L
        private const val SILENCE_TIMEOUT_MS = 50_000L
    }

    private val http = OkHttpClient.Builder()
        .pingInterval(SILENCE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(false)
        .build()

    @Volatile
    private var socket: WebSocket? = null

    @Volatile
    private var closedByUs = false

    @Volatile
    private var backoffMs = INITIAL_BACKOFF_MS

    @Volatile
    private var reconnectJob: Job? = null

    @Volatile
    var connected: Boolean = false
        private set

    /** 保持与调用方签名兼容；实际 token 统一从 `TokenStore` 与 `ApiClient.doRefresh` 获取 */
    fun start(@Suppress("UNUSED_PARAMETER") token: suspend () -> String?) {
        closedByUs = false
        connect()
    }

    fun stop() {
        closedByUs = true
        connected = false
        AppState.wsConnected = false
        synchronized(this) {
            reconnectJob?.cancel()
            reconnectJob = null
        }
        try {
            socket?.close(1000, "client closing")
        } catch (_: Exception) {
            // 已经关了
        }
        socket = null
    }

    private fun connect() {
        if (closedByUs) return

        val access = TokenStore.access()
        if (access.isNullOrBlank()) {
            WorkerLog.add(context, "ws: 无 access token，暂不连接")
            scheduleReconnect()
            return
        }

        val base = MainActivity.BASE_URL.trimEnd('/')
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
        val resume = if (lastSeq > 0) "&resumeFrom=$lastSeq" else ""
        val url = "$base/ws?token=${java.net.URLEncoder.encode(access, "UTF-8")}$resume"

        val request = Request.Builder().url(url).build()
        val previous = socket
        socket = http.newWebSocket(request, listener)
        try {
            previous?.cancel()
        } catch (_: Exception) {
            // 已经关闭
        }
    }

    private val listener = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (socket !== webSocket) return
            connected = true
            AppState.wsConnected = true
            backoffMs = INITIAL_BACKOFF_MS
            WorkerLog.add(context, "ws: 已连接")
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (socket !== webSocket) return
            handle(text)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (socket !== webSocket) return
            connected = false
            AppState.wsConnected = false
            WorkerLog.add(context, "ws: 断开 ${t.javaClass.simpleName} ${t.message}")
            scheduleReconnect()
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            if (socket !== webSocket) return
            connected = false
            AppState.wsConnected = false
            if (!closedByUs) {
                WorkerLog.add(context, "ws: 服务端关闭 code=$code")
                scheduleReconnect()
            }
        }
    }

    private fun handle(text: String) {
        val json = try {
            JSONObject(text)
        } catch (_: Exception) {
            return
        }
        when (json.optString("type")) {
            "ready" -> {
                val seq = json.optLong("seq", 0)
                if (seq > lastSeq) lastSeq = seq
                WorkerLog.add(context, "ws: 鉴权通过（seq=$seq）")
            }
            "auth.failed" -> {
                WorkerLog.add(context, "ws: 鉴权失败 ${json.optString("code")}，尝试刷新 token")
                connected = false
                AppState.wsConnected = false
                scheduleReconnect(forceRefresh = true)
            }
            "event" -> {
                val seq = json.optLong("seq", 0)
                if (seq > lastSeq) lastSeq = seq
                when (val kind = json.optString("kind")) {
                    "notice.published", "notice.read" -> {
                        val payload = json.optJSONObject("payload")
                        WorkerLog.add(context, "ws: 新通知 ${payload?.optString("id").orEmpty()}")
                        onEvent()
                    }
                    "checkin.opened" -> {
                        WorkerLog.add(context, "ws: 签到已开启")
                        onEvent()
                    }
                    else -> WorkerLog.add(context, "ws: 事件 $kind seq=$seq（本端未处理）")
                }
            }
        }
    }

    private fun scheduleReconnect(forceRefresh: Boolean = false) {
        if (closedByUs) return
        val waitMs: Long
        synchronized(this) {
            if (reconnectJob?.isActive == true) return
            waitMs = backoffMs
            backoffMs = min(backoffMs * 2, MAX_BACKOFF_MS)
            reconnectJob = AppScope.io.launch {
                try {
                    delay(waitMs)
                    if (closedByUs) return@launch

                    if (forceRefresh || !TokenStore.accessFresh()) {
                        ApiClient.doRefresh(context)
                    }
                    if (TokenStore.access().isNullOrBlank()) {
                        WorkerLog.add(context, "ws: 无可用 token，停止重连")
                        return@launch
                    }

                    socket?.let { old ->
                        socket = null
                        try {
                            old.close(1000, "reconnecting")
                        } catch (_: Exception) {
                            // 已经关了
                        }
                    }
                    synchronized(this@RealtimeClient) { reconnectJob = null }
                    connect()
                } catch (_: CancellationException) {
                    // stop() 主动取消重连
                } catch (e: Exception) {
                    WorkerLog.add(context, "ws: 重连失败 ${e.javaClass.simpleName} ${e.message}")
                    synchronized(this@RealtimeClient) { reconnectJob = null }
                    scheduleReconnect()
                } finally {
                    synchronized(this@RealtimeClient) {
                        if (reconnectJob?.isActive != true) reconnectJob = null
                    }
                }
            }
        }
    }
}
