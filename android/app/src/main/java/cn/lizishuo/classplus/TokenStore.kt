package cn.lizishuo.classplus

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

/**
 * App 自己的凭证存储。
 *
 * ## 为什么不用 WebView 的 Cookie / localStorage
 *
 * ClassPlus 全站用 `Authorization: Bearer`，token 在网页的 **localStorage** 里。
 * 原生侧**读不到** localStorage（除非 `evaluateJavascript`，但 access 只有
 * 15 分钟，过期后后台就哑火了）。
 *
 * 所以走这条路：网页登录成功后，把 access 交给原生 → 原生调
 * `POST /api/auth/app-session` 换一条**独立**会话 → 把 refresh 加密存这里。
 * 之后后台轮询自己轮换，与网页那条链互不干扰
 * （共有一条链会因严格轮换互相踢死）。
 *
 * ## 为什么必须加密
 *
 * 明文 prefs 等于把 30 天有效的凭证写在便签上。`EncryptedSharedPreferences`
 * 由 Android Keystore 背书，密钥不出 TEE/StrongBox。
 * 再配合 manifest 的 `allowBackup=false` —— 否则加密串能被备份到另一台设备，
 * 加密就白做了。
 */
object TokenStore {
    private const val FILE = "cp_secure"
    private const val KEY_ACCESS = "access_token"
    private const val KEY_REFRESH = "refresh_token"
    private const val KEY_EXPIRES_AT = "expires_at"

    private var prefs: SharedPreferences? = null
    /** 应用上下文，仅用于写诊断日志（`save()` 里没有 context 参数） */
    private var appContext: Context? = null

    fun init(context: Context) {
        appContext = context.applicationContext
        if (prefs != null) return
        prefs = try {
            val masterKey = MasterKey.Builder(context.applicationContext)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            EncryptedSharedPreferences.create(
                context.applicationContext,
                FILE,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
            )
        } catch (e: Exception) {
            /**
             * Keystore 不可用（极少数定制 ROM / 恢复出厂后密钥失效）
             * → 退回普通 prefs，但**把标记写出来**，让设置页能提示用户
             * "本机存储不安全，建议重新登录"。
             * 直接崩掉更糟：那就完全用不了。
             */
            context.applicationContext.getSharedPreferences("cp_fallback_${FILE}", Context.MODE_PRIVATE)
                .also { it.edit().putBoolean("insecure_fallback", true).apply() }
        }
    }

    /** 是否退到了明文存储（给设置页提示用） */
    fun isInsecure(): Boolean =
        prefs?.getBoolean("insecure_fallback", false) == true

    fun save(accessToken: String, refreshToken: String, expiresInSec: Int) {
        /**
         * 明文回退时**不落 refresh token**（2026-12-09 安全审查 M-5）。
         *
         * Keystore 不可用时会退到普通 SharedPreferences，那里是明文。
         * 原来照常把 30 天有效的 refresh 写进去 ——
         * `cp_fallback_cp_secure.xml` 里 `refresh_token` 直接可读
         * （root、备份提取、或装了 debug 包 + adb 都能拿到）。
         *
         * 现在的取舍：
         *   · access token 仍写（15 分钟，且只在内存态之外多留一份便于冷启动）
         *   · **refresh 不写** → `hasSession()` 返回 false
         *     → 网页侧看到"未建立会话"会走重新登录
         *   · 安全优先于便利：宁可每次冷启动重新登录，
         *     也不要在明文文件里躺一个 30 天的凭证
         */
        if (isInsecure()) {
            prefs?.edit()
                ?.putString(KEY_ACCESS, accessToken)
                ?.remove(KEY_REFRESH)
                ?.putLong(KEY_EXPIRES_AT, System.currentTimeMillis() + expiresInSec * 1000L)
                ?.apply()
            appContext?.let {
                WorkerLog.add(it, "token: Keystore 不可用，已跳过 refresh 落盘（需重新登录）")
            }
            return
        }

        prefs?.edit()
            ?.putString(KEY_ACCESS, accessToken)
            ?.putString(KEY_REFRESH, refreshToken)
            ?.putLong(KEY_EXPIRES_AT, System.currentTimeMillis() + expiresInSec * 1000L)
            ?.apply()
    }

    fun access(): String? = prefs?.getString(KEY_ACCESS, null)

    fun refresh(): String? = prefs?.getString(KEY_REFRESH, null)

    fun expiresAt(): Long = prefs?.getLong(KEY_EXPIRES_AT, 0L) ?: 0L

    /** access 是否还够用（留 60 秒余量，避免"刚好过期"的边界） */
    fun accessFresh(): Boolean {
        val token = access()
        if (token.isNullOrBlank()) return false
        return System.currentTimeMillis() < expiresAt() - 60_000
    }

    fun clear() {
        prefs?.edit()
            ?.remove(KEY_ACCESS)
            ?.remove(KEY_REFRESH)
            ?.remove(KEY_EXPIRES_AT)
            ?.apply()
    }

    fun hasSession(): Boolean = !refresh().isNullOrBlank()
}
