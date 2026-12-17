package cn.lizishuo.classplus

import android.content.Context
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.math.min

/**
 * 实时通知客户端（WebSocket）。
 *
 * ## 为什么现在才补
 *
 * nginx 里 `/ws` 的 location 很早就配好了，`PresenceForegroundService`
 * 也一直留着一个"长连接"的注释 —— 但**后端从来没有 WS 端点，
 * App 侧也从来没有 WS 客户端**。两边都是空的，所以实时性只能靠轮询。
 *
 * 现在后端补了 `RealtimeGateway`（`/ws`），这里补客户端。
 *
 * ## 协议
 *
 * ```
 * wss://<host>/ws?token=<accessToken>
 * ```
 *
 * 服务端下发（协议 v1，与 `packages/shared/src/realtime.ts` 同一份定义）：
 * ```json
 * { "v": 1, "type": "ready", "seq": 128, "classCodes": ["20260001"] }
 * { "v": 1, "type": "event", "seq": 129, "kind": "notice.published", "payload": {"id":"12"} }
 * { "v": 1, "type": "auth.failed", "code": "bad_token" }
 * ```
 *
 * ## 收到消息只做一件事
 *
 * 触发一次 `NoticePoller.pollOnce()` —— **不自己拼通知**。
 * 这样"弹什么、游标怎么走"仍然只有一处逻辑，
 * 不会出现"推送内容和列表不一致"。
 *
 * ## 重连
 *
 * `@nestjs/platform-ws` 底层是无状态的 `ws`，没有 socket.io 那套自动重连。
 * 这里自己做指数退避：3s → 6s → 12s → … 最多 60s。
 * 每次重连前确保 access token 是新的（它只有 15 分钟寿命）。
 */
class RealtimeClient(
    private val context: Context,
    /** 收到任意业务事件后回调（当前只有 notice.published） */
    private val onEvent: () -> Unit,
) {
    /** 已处理到的最大序号（协议 v1 用；0 表示还没收到过事件） */
    @Volatile
    private var lastSeq = 0L

    companion object {
        private const val INITIAL_BACKOFF_MS = 3_000L
        private const val MAX_BACKOFF_MS = 60_000L
        /** 服务端 30 秒 ping 一次；50 秒收不到任何帧就认为死了 */
        private const val SILENCE_TIMEOUT_MS = 50_000L
    }

    private val http = OkHttpClient.Builder()
        .pingInterval(SILENCE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS) // 0 = 不超时（WS 需要长连接）
        .retryOnConnectionFailure(false) // 重连由我们自己控制节奏
        .build()

    @Volatile
    private var socket: WebSocket? = null

    @Volatile
    private var closedByUs = false

    @Volatile
    private var backoffMs = INITIAL_BACKOFF_MS

    /** 同一时刻只允许一条重连等待线（否则 onClosed + auth.failed 会各起一条，连出两个 socket） */
    @Volatile
    private var reconnectPending = false

    @Volatile
    var connected: Boolean = false
        private set

    /** 连接用的 access token；由服务在每次（重）连前刷新 */
    private var tokenProvider: (suspend () -> String?)? = null

    fun start(token: suspend () -> String?) {
        tokenProvider = token
        closedByUs = false
        connect()
    }

    fun stop() {
        closedByUs = true
        connected = false
        AppState.wsConnected = false
        synchronized(this) { reconnectPending = false }
        try {
            socket?.close(1000, "client closing")
        } catch (_: Exception) {
            // 已经关了
        }
        socket = null
    }

    private fun connect() {
        if (closedByUs) return

        // token 拿不到就没法连 —— 交给上层等下次会话建立
        val access = TokenStore.access()
        if (access.isNullOrBlank()) {
            WorkerLog.add(context, "ws: 无 access token，暂不连接")
            scheduleReconnect()
            return
        }

        val base = MainActivity.BASE_URL.trimEnd('/')
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
        /*
          `resumeFrom`：把已经处理到的 seq 带给服务端，它会补发漏掉的几条。
          没有它，断线重连只能靠一次全量拉取 —— 这正是旧实现断线就退回
          60 秒轮询的根本原因（不知道漏了什么）。
        */
        val resume = if (lastSeq > 0) "&resumeFrom=$lastSeq" else ""
        val url = "$base/ws?token=${java.net.URLEncoder.encode(access, "UTF-8")}$resume"

        val request = Request.Builder().url(url).build()
        val previous = socket
        socket = http.newWebSocket(request, listener)
        // 替换旧连接：旧连接的回调会被 listener 的 socket 身份检查忽略
        try {
            previous?.cancel()
        } catch (e: Exception) {
            // 已经关闭
        }
    }

    private val listener = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (socket !== webSocket) return
            connected = true
            AppState.wsConnected = true
            backoffMs = INITIAL_BACKOFF_MS // 连上了就把退避重置
            WorkerLog.add(context, "ws: 已连接")
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (socket !== webSocket) return
            handle(text)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            // 旧 socket 的失败不能影响已经替换上来的新连接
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
        } catch (e: Exception) {
            return
        }
        when (json.optString("type")) {
            "ready" -> {
                val seq = json.optLong("seq", 0)
                if (seq > lastSeq) lastSeq = seq
                WorkerLog.add(context, "ws: 鉴权通过（seq=$seq）")
            }
            "auth.failed" -> {
                /**
                 * token 失效：先尝试刷新再重连，别一直用坏 token 打服务端。
                 * `doRefresh` 只在 `bad_refresh` 时清凭证，502/超时不会误清。
                 */
                WorkerLog.add(context, "ws: 鉴权失败 ${json.optString("code")}，尝试刷新 token")
                connected = false
                AppState.wsConnected = false
                scheduleReconnect(forceRefresh = true)
            }
            /*
              ---- 协议 v1（唯一格式）----
              服务端**不再**下发 v0 的 `{type:'notice.published'}`。
              传输语义（type=event）与业务语义（kind）分开，并带 seq ——
              记住它，重连时用 `resumeFrom` 补发。
            */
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

    /**
     * 安排重连。
     *
     * 用一个独立线程 sleep 而不是协程：这个类不持有 scope 的生命周期，
     * 服务销毁时 `stop()` 会把 `closedByUs` 置 true，睡醒后自然退出。
     */
    private fun scheduleReconnect(forceRefresh: Boolean = false) {
        if (closedByUs) return
        synchronized(this) {
            if (reconnectPending) return
            reconnectPending = true
        }
        val delay = backoffMs
        backoffMs = min(backoffMs * 2, MAX_BACKOFF_MS)

        Thread {
            // 闸门释放后由谁负责：本线程没走到「交出连接」就必须在 finally 释放
            var handedOff = false
            try {
                Thread.sleep(delay)
                if (closedByUs) return@Thread

                /**
                 * access token 只有 15 分钟寿命。重连前必须确保它是新的，
                 * 否则会立刻再吃一个 auth.failed，形成"重连风暴"。
                 */
                if (forceRefresh || !TokenStore.accessFresh()) {
                    kotlinx.coroutines.runBlocking {
                        ApiClient.doRefresh(context)
                    }
                }
                if (TokenStore.access().isNullOrBlank()) {
                    // 会话彻底没了：等网页登录后 `adoptSession` 再来
                    WorkerLog.add(context, "ws: 无可用 token，停止重连")
                    return@Thread
                }

                /**
                 * 先把旧 socket 摘掉并释放重连闸，再调用 connect()。
                 *
                 * connect() 里的 `http.newWebSocket(...)` 立即返回，失败/关闭回调在
                 * OkHttp 调度线程异步执行；新 socket 可能在 connect() 返回前就回调
                 * onFailure/onClosed。若闸门此时还被本线程占着，那次 scheduleReconnect()
                 * 会被丢弃，之后闸门虽在 finally 释放却再没人调度，实时通道就永久失联。
                 * 先摘 socket（旧连接的回调因身份检查被忽略）再放开闸门，回调就能排上新的重连。
                 */
                socket?.let { old ->
                    socket = null
                    try {
                        old.close(1000, "reconnecting")
                    } catch (_: Exception) {
                        // 已经关了
                    }
                }
                synchronized(this) { reconnectPending = false }
                handedOff = true
                connect()
            } catch (e: InterruptedException) {
                WorkerLog.add(context, "ws: 重连等待被中断")
            } catch (e: Exception) {
                WorkerLog.add(context, "ws: 重连失败 ${e.javaClass.simpleName} ${e.message}")
                // 同步失败（如 URL 非法 / 刷新异常）可能发生在交出连接之前：
                // 先释放闸门再排程，否则 scheduleReconnect 会被自己的闸门挡掉，重连链终止
                synchronized(this) { reconnectPending = false }
                handedOff = true
                scheduleReconnect()
            } finally {
                if (!handedOff) {
                    synchronized(this) { reconnectPending = false }
                }
            }
        }.start()
    }
}
