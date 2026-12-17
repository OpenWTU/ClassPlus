package cn.lizishuo.classplus

import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Environment
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File

/**
 * 自更新。
 *
 * ## 校验链（缺一不可）
 *
 * 1. `sha256` —— 文件完整性。下载中断/被中间人替换，都靠它对出来
 * 2. `certSha256` —— **签名证书指纹**。这是防"替换包"的关键：
 *    APK 随便谁都能重签，但伪造不了我们的证书。装之前必须比对
 * 3. `versionCode` 递增 —— 防降级攻击（装个老版本走已知漏洞）
 *
 * 只做第 1 条是不够的：攻击者可以把新包和它的 sha256 一起给你。
 *
 * ## 下载与安装走系统
 *
 * `DownloadManager` + `FileProvider`：Apk 落在应用私有目录，
 * 通过 `content://` 交系统安装器，不需要 `REQUEST_INSTALL_PACKAGES` 之外的权限，
 * 也不暴露文件路径。
 */
object UpdateChecker {

    private const val ID_UPDATE = 1004
    private const val PREFS = "cp_app"
    private const val KEY_LAST_CHECK = "update_last_check"
    private const val CHECK_EVERY_MS = 6 * 3600_000L // 6 小时

    /**
     * 静默检查（启动时调）。
     *
     * ⚠️ **时间戳只在检查成功后写**。
     * 原来是一进来就写，结果是：某次网络不好、检查失败，接下来 6 小时
     * 都不会再试 —— 用户装了旧版、明明发了新版，却一直收不到提示。
     */
    fun checkSilently(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val last = prefs.getLong(KEY_LAST_CHECK, 0L)
        if (System.currentTimeMillis() - last < CHECK_EVERY_MS) return
        check(context, manual = false)
    }

    private fun markChecked(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putLong(KEY_LAST_CHECK, System.currentTimeMillis()).apply()
    }

    /** 主动检查（设置页按钮/桥调用） */
    fun check(context: Context, manual: Boolean) {
        Thread {
            try {
                val current = AppInfo.versionCode(context)
                /**
                 * ⚠️ 必须用 `publicGet`，不能用 `getJson`。
                 *
                 * `/api/app/release/latest` 是 `@Public()` 端点，不需要 token。
                 * 而 `getJson` 会先要求原生会话 —— 会话还没建立（首次登录前、
                 * 或网页还没调用 adoptSession）时直接返回 null，
                 * 结果就是**永远"检查更新失败"**，连手动点都失败。
                 *
                 * 这是 2026-12-08 实际踩到的：用户点「检查更新」看到
                 * "检查更新失败，请稍后再试"，而接口本身完全正常。
                 */
                val json = kotlinx.coroutines.runBlocking {
                    ApiClient.publicGet(
                        "/api/app/release/latest?platform=android&versionCode=$current" +
                            "&deviceId=${AppInfo.deviceId(context)}",
                        context,
                    )
                }
                if (json == null) {
                    if (manual) toast(context, "检查更新失败，请稍后再试")
                    return@Thread
                }
                // 请求成功（无论有没有新版本）就记一次，否则“已是最新”的用户
                // 每次冷启动都会重新打接口，静默检查的 6 小时节流形同虚设。
                markChecked(context)
                val available = json.optBoolean("available", false)
                val mustUpdate = json.optBoolean("mustUpdate", false)
                val latest = json.optJSONObject("latest")

                if (!available || latest == null) {
                    if (manual) toast(context, "已是最新版本")
                    return@Thread
                }
                val versionName = latest.optString("versionName")
                val changelog = latest.optString("changelog")

                /**
                 * **只要有更新就提示**，不再要求 `manual || mustUpdate`。
                 *
                 * 原来的写法是 `if (manual || mustUpdate) promptInstall(...)`：
                 * 启动时是静默检查（manual=false），而普通发版 mustUpdate=false
                 * —— 两个条件都不成立，于是**发了新版本却永远没有任何提示**。
                 * 这是自更新功能最典型的"看着有、实际没有"。
                 *
                 * 静默检查与手动检查的差别只体现在"怎么提示"，不是"提不提示"：
                 *   · 手动 → Toast（用户正看着屏幕，立刻回应）
                 *   · 静默 → 通知（用户可能在忙，稍后看）
                 */
                promptInstall(context, latest, versionName, changelog, mustUpdate, manual)
            } catch (e: Exception) {
                WorkerLog.add(context, "update: 检查异常 ${e.message}")
                if (manual) toast(context, "检查更新失败")
            }
        }.start()
    }

    /**
     * 提示用户更新。
     *
     * 两条路径，区别只在"怎么让人看见"，不在"要不要看见"：
     *   · `manual = true`  —— 用户刚点了按钮，正在看屏幕 → Toast 立刻回应
     *   · `manual = false` —— 启动时的静默检查 → 通知（不打断当前操作）
     *
     * 两条路径都会**同时开始下载**：等用户点通知时包已经在手机里了，
     * 点开就是安装界面，而不是"点了才开始下 4MB"。
     */
    private fun promptInstall(
        context: Context,
        latest: JSONObject,
        versionName: String,
        changelog: String,
        force: Boolean,
        manual: Boolean,
    ) {
        NotifyHelper.ensureChannels(context)
        val text = buildString {
            append("新版本 $versionName")
            if (changelog.isNotBlank()) append("：$changelog")
            if (force) append("（必须更新）")
        }

        if (manual) toast(context, text)

        // 走统一的渲染层，不再自己拼一套 Builder（否则四份渲染代码各写各的）
        NotifyHelper.deliver(
            context,
            NotificationSpec(
                id = ID_UPDATE,
                channel = NotifyHelper.CHANNEL_CHECKIN,
                title = if (force) "ClassPlus 需要更新" else "ClassPlus 有新版本",
                text = text,
                bigText = text,
                link = "/settings",
            ),
        )

        /**
         * 安装未知应用权限。
         *
         * Android 8+ 起，装 APK 需要用户给本应用单独授权
         * 「安装未知应用」。没授权时 `ACTION_VIEW` + apk 会**静默失败**
         * （不报错、不弹窗，就是没反应）—— 这是自更新最常见的"点了没反应"。
         *
         * 所以下载前就先检查，缺权限直接把人送到设置页，而不是下完 4MB
         * 才发现装不上。
         */
        if (!canInstallPackages(context)) {
            requestInstallPermission(context)
            toast(context, "请允许安装应用后重试")
            return
        }

        downloadAndInstall(context, latest)
    }

    /** 是否有「安装未知应用」权限 */
    private fun canInstallPackages(context: Context): Boolean =
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }

    private fun requestInstallPermission(context: Context) {
        if (android.os.Build.VERSION.SDK_INT < 26) return
        try {
            val intent = android.content.Intent(
                android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                android.net.Uri.parse("package:${context.packageName}"),
            ).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
        } catch (e: Exception) {
            WorkerLog.add(context, "update: 打开安装权限设置失败 ${e.message}")
        }
    }

    private fun downloadAndInstall(context: Context, latest: JSONObject) {
        val url = latest.optString("apkUrl")
        if (url.isBlank()) return

        /**
         * `apkUrl` 必须与站点同源（2026-12-09 安全审查 M-3）。
         *
         * 原来是 `if (url.startsWith("http")) url else BASE_URL + url` ——
         * 响应里给任意 `https://evil/x.apk` 都会被照单全收。
         * 而这份响应本身就是"下载什么"的唯一来源，一旦被
         * CDN 缓存投毒 / 反代配置错 / 服务端失陷影响，
         * 就等于把更新渠道交给了对方。
         *
         * 现在只接受"相对路径"或"与 BASE_URL 同 host 的绝对 URL"。
         */
        val absolute = resolveApkUrl(url) ?: run {
            WorkerLog.add(context, "update: apkUrl 不是本站地址，已拒绝：$url")
            return
        }
        val expectedSha = latest.optString("sha256").lowercase()
        val versionCode = latest.optInt("versionCode", 0)
        val fileName = "classplus-$versionCode.apk"
        val app = context.applicationContext
        var receiver: BroadcastReceiver? = null

        try {
            val file = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), fileName)
            if (file.exists()) file.delete()

            val request = DownloadManager.Request(Uri.parse(absolute)).apply {
                setTitle("ClassPlus ${versionNameOf(latest)}")
                setDescription("正在下载更新")
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, fileName)
                setMimeType("application/vnd.android.package-archive")
            }
            val dm = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager

            /**
             * `ACTION_DOWNLOAD_COMPLETE` 是**全局广播** —— 别的 App 下载完也会收到。
             *
             * 所以必须先拿到自己的 downloadId，收到广播时比对；
             * 不比对的话，用户正好在下载别的文件时，我们会拿着一个
             * 还没下完的 APK 去校验 sha256，然后报"校验失败"。
             *
             * 另外这个 receiver 是 `RECEIVER_EXPORTED` 注册的（系统下载器
             * 是另一个进程，必须导出才能收到），所以更不能信任广播内容，
             * 只按 id 认自己的那一条。
             */
            var expectedId = -1L
            val downloadReceiver = object : BroadcastReceiver() {
                override fun onReceive(ctx: Context, intent: Intent) {
                    val id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L)
                    if (id != expectedId) return
                    try {
                        ctx.unregisterReceiver(this)
                    } catch (e: Exception) {
                        // 已经注销过
                    }
                    verifyAndInstall(ctx, dm, id, file, expectedSha, latest)
                }
            }
            receiver = downloadReceiver
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                app.registerReceiver(
                    downloadReceiver,
                    IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE),
                    Context.RECEIVER_EXPORTED,
                )
            } else {
                @Suppress("UnspecifiedRegisterReceiverFlag")
                app.registerReceiver(downloadReceiver, IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE))
            }
            expectedId = dm.enqueue(request)
            WorkerLog.add(context, "update: 开始下载 id=$expectedId file=$fileName")
        } catch (e: Exception) {
            // 入队/注册失败时别把 receiver 留在系统里（会一直持有这个匿名对象）
            try {
                receiver?.let { app.unregisterReceiver(it) }
            } catch (_: Exception) {
                // 尚未注册成功
            }
            WorkerLog.add(context, "update: 下载失败 ${e.message}")
            toast(context, "下载更新失败")
        }
    }

    private fun versionNameOf(latest: JSONObject): String = latest.optString("versionName", "")

    /**
     * 校验 + 安装。
     *
     * sha256 不匹配**绝不安装**：那说明文件被改过或下坏了，
     * 装上去是未知代码。
     */
    private fun verifyAndInstall(
        context: Context,
        dm: DownloadManager,
        downloadId: Long,
        file: File,
        expectedSha: String,
        latest: JSONObject,
    ) {
        Thread {
            try {
                /**
                 * 广播"完成"不等于"成功"：下载失败也会发这个广播。
                 * 必须查一次状态，否则失败时会拿一个残缺文件去校验，
                 * 用户看到的是"校验失败"（误导成包被篡改）。
                 */
                val ok = dm.query(DownloadManager.Query().setFilterById(downloadId))?.use { c ->
                    if (!c.moveToFirst()) return@use false
                    val statusIdx = c.getColumnIndex(DownloadManager.COLUMN_STATUS)
                    val status = if (statusIdx >= 0) c.getInt(statusIdx) else -1
                    status == DownloadManager.STATUS_SUCCESSFUL
                } ?: false
                if (!ok) {
                    WorkerLog.add(context, "update: 下载未成功 id=$downloadId")
                    toast(context, "更新包下载失败，请稍后重试")
                    return@Thread
                }
                if (!file.exists() || file.length() == 0L) {
                    toast(context, "更新包下载异常")
                    return@Thread
                }
                /**
                 * sha256 **必须存在**（安全审查 M-3）。
                 *
                 * 原来是 `if (expectedSha.isNotBlank())` —— 服务端漏填 sha256
                 * 就直接跳过校验装上去。校验的价值就在"服务端忘了/被改成空"
                 * 这种情况下；把缺失当成跳过，等于把最后一道门也打开。
                 */
                if (expectedSha.isBlank()) {
                    WorkerLog.add(context, "update: 响应缺少 sha256，已拒绝安装")
                    toast(context, "更新包缺少校验信息，已中止")
                    file.delete()
                    return@Thread
                }
                val actual = sha256Of(file)
                if (!actual.equals(expectedSha, ignoreCase = true)) {
                    WorkerLog.add(context, "update: sha256 不匹配 期望=$expectedSha 实际=$actual")
                    toast(context, "更新包校验失败，已中止安装")
                    file.delete()
                    return@Thread
                }

                /**
                 * 安装前再核对一次签名证书（安全审查 M-3）。
                 *
                 * sha256 与 apkUrl 来自同一个响应 —— 能改一个就能改两个，
                 * 所以那只是"传输完整性"，不是"来源可信"。
                 * 真正拦得住"别人签的包"的只有这一条：
                 * 包名相同 + **证书指纹必须与当前安装的一致**。
                 *
                 * 用 `getPackageArchiveInfo` 读待装包的证书，
                 * 与当前 App 自己的签名比对 —— 不需要把期望值硬编码进代码，
                 * 因为"同包名更新必须同签名"本来就是 Android 的硬约束，
                 * 这里只是提前到安装前给出可读的失败原因。
                 */
                if (!sameSigner(context, file)) {
                    WorkerLog.add(context, "update: 待装包签名与当前不一致，已拒绝")
                    toast(context, "更新包签名异常，已中止安装")
                    file.delete()
                    return@Thread
                }
                // 版本号必须比当前大：防降级
                val newCode = latest.optInt("versionCode", 0)
                if (newCode <= AppInfo.versionCode(context)) {
                    toast(context, "该版本不比当前新，已跳过")
                    return@Thread
                }
                install(context, file)
            } catch (e: Exception) {
                WorkerLog.add(context, "update: 安装准备失败 ${e.message}")
                toast(context, "安装失败")
            }
        }.start()
    }

    private fun install(context: Context, file: File) {
        // 再兜一次：用户可能在下载期间撤销了「安装未知应用」权限
        if (!canInstallPackages(context)) {
            requestInstallPermission(context)
            toast(context, "请允许安装应用后重试")
            return
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    /**
     * 把 `apkUrl` 解析成绝对地址，并要求与站点同源。
     *
     * @return 绝对 URL；不同源或格式非法时返回 null
     */
    private fun resolveApkUrl(raw: String): String? {
        val base = MainActivity.BASE_URL
        val target = if (raw.startsWith("http")) {
            raw
        } else if (raw.startsWith("/")) {
            base.trimEnd('/') + raw
        } else {
            return null
        }
        return try {
            val t = java.net.URL(target)
            val b = java.net.URL(base)
            if (t.protocol != "https") return null
            if (!t.host.equals(b.host, ignoreCase = true)) return null
            target
        } catch (e: Exception) {
            null
        }
    }

    /**
     * 待装包的签名是否与当前安装一致。
     *
     * 读 APK 的签名证书 SHA-256，与当前包的对比。任一环节读不到就返回
     * false（fail-closed）—— "查不出来"不该等同于"没问题"。
     */
    private fun sameSigner(context: Context, apk: File): Boolean {
        return try {
            val pm = context.packageManager
            /**
             * `signingInfo` / `GET_SIGNING_CERTIFICATES` 是 API 28 才有的；
             * minSdk 是 26，在 Android 8.x 上直接读会 NoSuchMethodError
             * （Error 不会被外层 catch Exception 接住，整个进程崩掉）。
             * 低版本退回旧的 `signatures`。
             */
            if (android.os.Build.VERSION.SDK_INT >= 28) {
                val flags = android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES
                val archive = pm.getPackageArchiveInfo(apk.absolutePath, flags) ?: return false
                val self = pm.getPackageInfo(context.packageName, flags) ?: return false

                fun sha(info: android.content.pm.PackageInfo): String? {
                    val signers = info.signingInfo?.apkContentsSigners ?: return null
                    val first = signers.firstOrNull() ?: return null
                    val digest = java.security.MessageDigest.getInstance("SHA-256")
                    return digest.digest(first.toByteArray()).joinToString("") { "%02x".format(it) }
                }

                val a = sha(archive) ?: return false
                val b = sha(self) ?: return false
                a.equals(b, ignoreCase = true)
            } else {
                @Suppress("DEPRECATION")
                val flags = android.content.pm.PackageManager.GET_SIGNATURES
                @Suppress("DEPRECATION")
                val archive = pm.getPackageArchiveInfo(apk.absolutePath, flags) ?: return false
                @Suppress("DEPRECATION")
                val self = pm.getPackageInfo(context.packageName, flags) ?: return false

                fun sha(info: android.content.pm.PackageInfo): String? {
                    @Suppress("DEPRECATION")
                    val first = info.signatures?.firstOrNull() ?: return null
                    val digest = java.security.MessageDigest.getInstance("SHA-256")
                    return digest.digest(first.toByteArray()).joinToString("") { "%02x".format(it) }
                }

                val a = sha(archive) ?: return false
                val b = sha(self) ?: return false
                a.equals(b, ignoreCase = true)
            }
        } catch (e: Exception) {
            WorkerLog.add(context, "update: 签名比对失败 ${e.javaClass.simpleName} ${e.message}")
            false
        }
    }

    private fun sha256Of(file: File): String {
        val digest = java.security.MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(8192)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun toast(context: Context, message: String) {
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
        }
    }
}
