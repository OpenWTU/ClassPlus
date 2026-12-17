package cn.lizishuo.classplus

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

/**
 * 后台用的最小 HTTP 客户端。
 *
 * ## 与旧壳最大的区别：Bearer，不是 Cookie
 *
 * 旧壳从 `CookieManager.getCookie()` 取会话（`ApiClient.kt:30-34`）。
 * ClassPlus **没有 cookie 鉴权**（`JwtAuthGuard` 只认 `Authorization` 头），
 * 所以那条路在这里必然失效 —— 整份重写。
 *
 * ## 401 的处理
 *
 * access 只有 15 分钟。401 时用**自己的** refreshToken 轮换一次再重试；
 * 刷新也失败（`bad_refresh`）就让调用方降级成"提示用户打开 App 重新登录"，
 * 并**停止轮询** —— 不然会每 15 分钟无意义地打一次接口。
 *
 * ## 为什么不用 OkHttp 统一封装
 *
 * 轮询只需要 GET / POST 各一个，用 `HttpURLConnection` 省一个依赖；
 * OkHttp 留给长连接（`RealtimeService`）和 APK 下载（要 Range + 无缓存）。
 */
object ApiClient {

    class HttpError(val code: Int, val body: String) : Exception("HTTP $code: ${body.take(200)}")

    /* -------------------------------------------------------------- 公共入口 */

    /** GET JSON；401 会自动刷新一次并重试 */
    suspend fun getJson(context: Context, path: String): JSONObject? =
        request(context, "GET", path, null)

    /** POST JSON */
    suspend fun postJson(context: Context, path: String, body: JSONObject?): JSONObject? =
        request(context, "POST", path, body)

    /**
     * 把路径归一成 `/api/...`。
     *
     * ## 为什么要有这一步（2026-12-09 补）
     *
     * 本类的约定是"调用方传完整路径（含 `/api`）"，但这条约定**没有任何
     * 编译期保障**。一次改动里我在三个新调用点漏了前缀：
     *   `/checkin/todo`、`/timetable/today`、`/notices/mark-read`
     *
     * 后果特别隐蔽：nginx 的 SPA 回退会把这些路径当成前端路由，
     * **返回 200 + index.html**。于是 HTTP 层看着"成功"，
     * 只有 JSON 解析失败返回 null —— 表现为"功能静默无效"，
     * 看请求日志还会以为一切正常。
     *
     * 所以这里兜一层：漏了前缀也能工作。显式写法仍是主路径，
     * 不做"全自动改写" —— 以后真有人要请求非 API 路径时不该被悄悄改掉。
     */
    private fun apiPath(path: String): String = when {
        path.startsWith("/api/") || path == "/api" -> path
        path.startsWith("/") -> "/api$path"
        else -> "/api/$path"
    }

    /**
     * 解析 JSON；失败时**记一笔**并返回 null。
     *
     * 原来是裸 `JSONObject(text)`，解析异常被外层 catch 吞掉，什么都不留 ——
     * 正是"HTML 当 JSON 解析"这种错误能潜伏很久的原因。
     * 现在把响应开头存进 WorkerLog，一眼能看出拿到的其实是 HTML。
     */
    private fun parseOrLog(context: Context, path: String, text: String): JSONObject? {
        if (text.isBlank()) return JSONObject()
        return try {
            JSONObject(text)
        } catch (e: Exception) {
            WorkerLog.add(
                context,
                "api: $path 响应不是 JSON（前 60 字：${text.take(60)}）",
            )
            null
        }
    }

    /**
     * 通用请求。
     *
     * @return 解析后的 JSON；网络错误返回 null（调用方据此决定重试/放弃）
     * @throws HttpError 只在需要区分语义时抛（轮询里全吞掉）
     */
    private suspend fun request(
        context: Context,
        method: String,
        path: String,
        body: JSONObject?,
    ): JSONObject? = withContext(Dispatchers.IO) {
        var retried = false
        while (true) {
            if (!TokenStore.accessFresh()) {
                // access 过期 → 先刷新。刷新失败说明会话死了，直接返回 null
                if (!refreshToken(context)) return@withContext null
            }
            val token = TokenStore.access()
            if (token.isNullOrBlank()) return@withContext null

            val url = URL(MainActivity.BASE_URL.trimEnd('/') + apiPath(path))
            var conn: HttpURLConnection? = null
            try {
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = method
                    connectTimeout = 15_000
                    readTimeout = 20_000
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Accept", "application/json")
                    // 版本头：服务端 426 闸门靠它判断契约版本；这里恒为当前版本
                    setRequestProperty("X-App-Api", "1")
                    setRequestProperty("X-App-Version-Code", AppInfo.versionCode(context).toString())
                    setRequestProperty("X-Client", "android-app")
                    if (body != null) {
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json; charset=utf-8")
                        OutputStreamWriter(outputStream, Charsets.UTF_8).use { it.write(body.toString()) }
                    }
                }

                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""

                when {
                    code in 200..299 -> return@withContext parseOrLog(context, path, text)

                    /**
                     * 401：可能是 access 刚好在这个窗口过期（服务端时钟更严）。
                     * 刷新一次再试；**只重试一次** —— 无限重试会在会话彻底失效时打成死循环。
                     */
                    code == 401 && !retried -> {
                        retried = true
                        if (!refreshToken(context)) return@withContext null
                    }

                    // 426：版本过低。这里不重试，让上层提示去更新
                    code == 426 -> return@withContext null

                    else -> return@withContext null
                }
            } catch (e: Exception) {
                return@withContext null
            } finally {
                conn?.disconnect()
            }
        }
        @Suppress("UNREACHABLE_CODE")
        null
    }

    /* ------------------------------------------------------------------ 刷新 */

    /**
     * 用 refreshToken 轮换一对新的。
     *
     * ⚠️ ClassPlus 的 refresh 是**严格轮换**：旧 token 一旦用于刷新就立刻作废。
     * 所以这里必须"成功即存" —— 如果刷新成功但存盘失败，下次就拿旧 token 去换，
     * 服务端会说 bad_refresh，会话就彻底丢了。
     */
    /**
     * 刷新令牌（严格轮换）。
     *
     * ## 三个必须做对的地方（原来三处都错了）
     *
     * ### ① 串行化
     *
     * `PollWorker`（WorkManager 线程）与 `PresenceForegroundService`（服务协程）
     * 会**同时**调这个方法。服务端的 refresh 是严格轮换的：先到的把旧 token
     * 作废并发新的，后到的拿着已作废的 token 去换 → 401 `bad_refresh`。
     * 原来没有互斥，两条路径一撞就把会话打成"失效"。
     *
     * 用 `Mutex` + 拿到锁后**双检**：等锁期间别人可能已经刷好了，
     * 这时直接返回成功，不做第二次无谓的轮换（否则又是一次抢跑）。
     *
     * ### ② 只有「确定失效」才清凭证
     *
     * 服务端对死 token 的回应是 **401 + `code: "bad_refresh"`**；
     * 而 502（部署时 nginx 重启的那一瞬间）、503、429、超时
     * 都是**暂时性**的，token 完全有效。
     *
     * 原来的代码是 `if (code !in 200..299) TokenStore.clear()` ——
     * 一次 502 就把 30 天有效的会话永久清掉，用户看到「后台会话：未建立」。
     * 这不是理论风险：本轮开发期间线上部署过十几次，
     * 每次都有一两秒的 502 窗口。
     *
     * ### ③ 区分返回值
     *
     * 调用方需要知道"该重试"还是"该重新登录"，所以返回三态
     * （`RefreshOutcome`），而不是布尔。
     */
    suspend fun refreshToken(context: Context): Boolean =
        doRefresh(context) == RefreshOutcome.REFRESHED

    enum class RefreshOutcome {
        /** 换到新的一对，已落盘 */
        REFRESHED,
        /** 暂时失败（网络/5xx/限流）。凭证保留，稍后重试 */
        TRANSIENT,
        /** 确定失效（401 bad_refresh / 服务端明确拒绝）。凭证已清 */
        DEAD,
    }

    /** 串行化 refresh：并发调用会排队，拿到锁后再双检 */
    private val refreshMutex = Mutex()

    suspend fun doRefresh(context: Context): RefreshOutcome = withContext(Dispatchers.IO) {
        refreshMutex.withLock {
            /**
             * 双检：等锁期间别的路径可能已经刷好了。
             * 再刷一次会拿同一个 refresh 去换 —— 服务端已把它作废，
             * 必然 401，白白污染日志、还可能误导下面把会话判死。
             */
            if (TokenStore.accessFresh()) return@withLock RefreshOutcome.REFRESHED

            val refresh = TokenStore.refresh()
            if (refresh.isNullOrBlank()) {
                // 从来就没有会话：不算"失效"，只是没有
                return@withLock RefreshOutcome.DEAD
            }

            val url = URL(MainActivity.BASE_URL.trimEnd('/') + "/api/auth/refresh")
            var conn: HttpURLConnection? = null
            try {
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15_000
                    readTimeout = 20_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty("X-Client", "android-app")
                    setRequestProperty("X-App-Api", "1")
                    setRequestProperty("X-App-Version-Code", AppInfo.versionCode(context).toString())
                }
                val payload = JSONObject().put("refreshToken", refresh).toString()
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }

                val code = conn.responseCode
                if (code !in 200..299) {
                    val body = conn.errorStream?.bufferedReader(Charsets.UTF_8)
                        ?.use { it.readText() } ?: ""
                    return@withLock classifyFailure(context, code, body, refresh)
                }

                val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                val json = JSONObject(text)
                val access = json.optString("accessToken")
                val nextRefresh = json.optString("refreshToken")
                val expiresIn = json.optInt("expiresIn", 900)

                /**
                 * 2xx 但字段残缺：这是服务端/中间层的异常响应，
                 * 不是"凭证失效"。保留旧凭证让下次重试 ——
                 * 清掉的风险远大于多试一次。
                 */
                if (access.isBlank() || nextRefresh.isBlank()) {
                    WorkerLog.add(context, "refresh: 响应缺字段，保留旧凭证待重试")
                    return@withLock RefreshOutcome.TRANSIENT
                }

                /**
                 * 刷新期间会话可能已被 `rebuildSession` 清空并换成新会话
                 * （它在 adoptMutex 下，不持有 refreshMutex）。旧链的结果
                 * 不能覆盖新会话，否则刚重建的会话被旧 token 覆盖。
                 */
                if (TokenStore.refresh() != refresh) {
                    return@withLock if (TokenStore.accessFresh()) {
                        RefreshOutcome.REFRESHED
                    } else {
                        RefreshOutcome.TRANSIENT
                    }
                }
                TokenStore.save(access, nextRefresh, expiresIn)
                RefreshOutcome.REFRESHED
            } catch (e: Exception) {
                // 超时 / DNS / 断网：纯暂时性
                WorkerLog.add(context, "refresh: 网络异常 ${e.javaClass.simpleName}（凭证已保留）")
                RefreshOutcome.TRANSIENT
            } finally {
                conn?.disconnect()
            }
        }
    }

    /**
     * 只有「服务端明确说这个 refresh 不认」才清凭证。
     *
     * 判据是 **401 且响应体 code == bad_refresh**（见 `auth.service.ts` 的
     * `refresh()`）。其余一律当暂时性：
     *   · 5xx / 502 / 503 —— 服务在重启或过载，token 没错
     *   · 429 —— 限流
     *   · 400 —— 请求体有问题（极少见），也不该毁掉会话
     *   · 426 —— 版本闸门（`/api/auth` 在白名单里，正常不会出现）
     */
    private fun classifyFailure(
        context: Context,
        code: Int,
        body: String,
        usedRefresh: String,
    ): RefreshOutcome {
        val isBadRefresh = code == 401 && body.contains("bad_refresh")
        return if (isBadRefresh) {
            /**
             * 只有本地 refresh 仍是刚被服务端拒绝的那个时才清。
             * 等待响应期间会话可能已被重建/换新，清掉会把新会话也一起毁掉。
             */
            if (TokenStore.refresh() == usedRefresh) {
                TokenStore.clear()
                WorkerLog.add(context, "refresh: 会话已被服务端判定失效（bad_refresh），已清除本地凭证")
                RefreshOutcome.DEAD
            } else {
                if (TokenStore.accessFresh()) RefreshOutcome.REFRESHED else RefreshOutcome.TRANSIENT
            }
        } else {
            WorkerLog.add(context, "refresh: HTTP $code（暂时性，凭证已保留）")
            RefreshOutcome.TRANSIENT
        }
    }

    /* ------------------------------------------------------------ 具体接口 */

    /** `GET /api/notices/pending?since=` —— 增量通知 */
    suspend fun pendingNotices(context: Context, since: String, limit: Int = 5): JSONObject? =
        getJson(context, "/api/notices/pending?since=$since&limit=$limit")

    /** `GET /api/app/config` —— 遥控开关（无需登录） */
    suspend fun appConfig(): JSONObject? = configCache?.let { return it }.also {
        // config 不需要 token，单独走一次不带 Authorization 的请求
        val json = publicGet("/api/app/config")
        if (json != null) configCache = json
        json
    }

    @Volatile
    private var configCache: JSONObject? = null

    /**
     * **不带鉴权**的 GET。
     *
     * 服务端有一批 `@Public()` 端点（`/app/config`、`/app/release/latest`、
     * `/app/log`），它们本来就允许匿名访问。用 `getJson` 去打这些端点是个坑：
     * `getJson` 会先检查 `TokenStore`，没有原生会话就直接返回 null ——
     * 于是"公开端点"在 App 里反而永远拿不到，而且报错信息还是
     * "检查更新失败"，完全指不到真正的原因。
     *
     * 所以凡是 `@Public()` 的端点，一律走这里。
     */
    suspend fun publicGet(path: String, context: Context? = null): JSONObject? =
        withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            try {
                val url = URL(MainActivity.BASE_URL.trimEnd('/') + apiPath(path))
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 12_000
                    readTimeout = 12_000
                    setRequestProperty("Accept", "application/json")
                }
                val code = conn.responseCode
                if (code !in 200..299) {
                    /**
                     * 把状态码记进 WorkerLog。
                     *
                     * 之前这里直接 `return null`，上层只能报一句
                     * "检查更新失败，请稍后再试" —— 而真正的原因可能是
                     * 404（apkUrl 配错）、500（服务端炸了）、或 426（版本闸门）。
                     * 三种原因的处置完全不同，却在界面上长得一样。
                     */
                    WorkerLog.add(
                        context ?: return@withContext null,
                        "publicGet $path → HTTP $code",
                    )
                    return@withContext null
                }
                val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                if (text.isBlank()) null else JSONObject(text)
            } catch (e: Exception) {
                if (context != null) WorkerLog.add(context, "publicGet $path 异常 ${e.message}")
                null
            } finally {
                conn?.disconnect()
            }
        }

    /** `POST /api/app/log` —— 崩溃/错误上报（不需登录） */
    suspend fun reportLog(entry: JSONObject) {
        withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            try {
                val url = URL(MainActivity.BASE_URL.trimEnd('/') + "/api/app/log")
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 10_000
                    readTimeout = 10_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
                val payload = JSONObject().put("entries", JSONArray().put(entry)).toString()
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }
                conn.responseCode // 触发请求
            } catch (e: Exception) {
                // 上报失败就失败，不许影响业务
            } finally {
                conn?.disconnect()
            }
        }
    }

    /**
     * 同步上报崩溃（在未捕获异常处理器里调用）。
     *
     * 必须是**同步 + 极短超时**：进程马上就要死了，
     * 用协程或长超时都来不及。失败就算了 ——
     * 绝不能因为上报而拖住崩溃处理。
     */
    fun reportCrashSync(context: Context, error: Throwable) {
        try {
            val url = URL(MainActivity.BASE_URL.trimEnd('/') + "/api/app/log")
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 3000
                readTimeout = 3000
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
            val detail = JSONObject().apply {
                put("exception", error.javaClass.name)
                put("stack", error.stackTraceToString().take(2000))
            }
            val entry = JSONObject().apply {
                put("kind", "crash")
                put("message", ("${error.javaClass.simpleName}: ${error.message ?: ""}").take(500))
                put("appVersionCode", AppInfo.versionCode(context))
                put("hostKind", "android_shell")
                put("deviceId", AppInfo.deviceId(context))
                put("detail", detail)
            }
            val payload = JSONObject().put("entries", JSONArray().put(entry)).toString()
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }
            conn.responseCode
            conn.disconnect()
        } catch (e: Exception) {
            // 上报失败不影响崩溃处理
        }
    }

    /**
     * 把网页交来的 accessToken 换成一条**独立**会话。
     *
     * 这是 `POST /api/auth/app-session` 的调用方。
     * 成功后原生就有了自己的 refresh，后台轮询不再依赖 WebView。
     */
    /** 串行化 adopt：网页侧可能连着触发多次（自动重试），不能并发换会话 */
    private val adoptMutex = Mutex()

    suspend fun adoptWebToken(context: Context, webAccessToken: String): Boolean =
        adoptMutex.withLock { adoptWebTokenLocked(context, webAccessToken) }

    private suspend fun adoptWebTokenLocked(context: Context, webAccessToken: String): Boolean =
        withContext(Dispatchers.IO) {
            /**
             * 拿到锁后双检：等锁期间可能已经换好了。
             * 这里不去解析 token 内容判断"是不是同一个"，只判断
             * "现在有没有可用的后台会话" —— 有就够了，再换一条
             * 只会在 `platform_session` 里多堆一行。
             */
            if (TokenStore.hasSession()) return@withContext true
            var conn: HttpURLConnection? = null
            try {
                val url = URL(MainActivity.BASE_URL.trimEnd('/') + "/api/auth/app-session")
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15_000
                    readTimeout = 20_000
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer $webAccessToken")
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    setRequestProperty("Accept", "application/json")
                }
                val payload = JSONObject()
                    .put("platform", "android")
                    .put("deviceId", AppInfo.deviceId(context))
                    .put("appVersionCode", AppInfo.versionCode(context))
                    .toString()
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }

                if (conn.responseCode !in 200..299) {
                    WorkerLog.add(context, "app-session HTTP ${conn.responseCode}")
                    return@withContext false
                }
                val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                val json = JSONObject(text)
                val access = json.optString("accessToken")
                val refresh = json.optString("refreshToken")
                if (access.isBlank() || refresh.isBlank()) return@withContext false
                TokenStore.save(access, refresh, json.optInt("expiresIn", 900))
                WorkerLog.add(context, "已接管 App 会话")
                true
            } catch (e: Exception) {
                WorkerLog.add(context, "app-session 异常 ${e.message}")
                false
            } finally {
                conn?.disconnect()
            }
        }
}
