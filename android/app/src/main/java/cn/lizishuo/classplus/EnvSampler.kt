package cn.lizishuo.classplus

import android.Manifest
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.wifi.WifiManager
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import kotlin.coroutines.resume

/**
 * 打卡瞬间的**环境指纹**采集（静默）。
 *
 * ## 它解决什么问题
 *
 * 之前的到场判定要求"预先配置教室 BSSID / BLE 信标"，可这两项一直是空的
 * （没有任何活动配过），所以置信度永远上不去。
 *
 * 换个方向：**不预设，先采集**。同一场活动里所有人都在同一个房间，
 * 他们看到的 WiFi / BLE 环境天然高度重合 —— 事后统计这个重合，
 * 就能反推出"这间教室长什么样"，再用它衡量每个个体的可信度。
 *
 * ## 只采"打卡那一瞬间"
 *
 * 不做连续采集。签到/签退成功时抓一次快照就够判断"你和同场的人是否
 * 在同一处"，而不构成移动轨迹。这与 `PresenceCollector`（窗口内连续
 * 采样、依赖预配置指纹）是两条独立链路。
 *
 * ## 隐私：不存原始 MAC
 *
 * 上报前一律 `sha256(salt|mac)` 截断成 8 字节 hex。
 * 盐按**活动**派生（见 [saltOf]），所以同活动内可比、跨活动不可比 ——
 * 能算共识，拼不出轨迹。
 */
object EnvSampler {

    private const val WIFI_MAX = 16
    private const val BLE_MAX = 8
    /** BLE 扫描窗口：够拿到教室里几台设备，又不至于让用户等 */
    private const val BLE_SCAN_MS = 2_500L
    /** 算法版本；改采集口径就 +1，服务端可据此区分数据 */
    private const val VERSION = 1

    /**
     * 采集并上报。**失败一律静默** —— 这是辅助数据，
     * 绝不能因为它出错就影响"签到成功"这个主流程。
     */
    suspend fun sample(context: Context, activityIdRaw: String?, windowKind: String?) {
        val activityId = activityIdRaw?.trim()?.toLongOrNull() ?: return
        if (!TokenStore.hasSession()) return
        val kind = if (windowKind == "out") "out" else "in"

        try {
            val salt = saltOf(activityId)
            val wifi = captureWifi(context, salt)
            val ble = captureBle(context, salt)
            val gps = lastKnownLocation(context)

            val body = JSONObject()
                .put("activityId", activityId.toString())
                .put("windowKind", kind)
                .put("capturedAt", isoNow())
                .put("wifi", wifi)
                .put("ble", ble)
                .put("deviceId", AppInfo.deviceId(context))
                .put("v", VERSION)
            if (gps != null) body.put("gps", gps)

            val res = ApiClient.postJson(context, "/api/checkin/presence/env", body)
            WorkerLog.add(
                context,
                "env: 采集完成 wifi=${wifi.length()} ble=${ble.length()} " +
                    if (res == null) "上报失败（静默）" else "已上报",
            )
        } catch (e: Exception) {
            WorkerLog.add(context, "env: 采集异常 ${e.javaClass.simpleName} ${e.message}")
        }
    }

    /**
     * 按活动派生哈希盐。
     *
     * **必须与服务端 `presence.service.ts` 的 `envSaltOf()` 完全一致**，
     * 否则客户端算出的哈希和别人的对不上，共识永远形成不了。
     * 两端各有一份实现是没办法的事（跨语言），所以两边都写了注释指向对方。
     *
     * 公式：`sha256("classplus.env.v1|" + activityId)` 取前 32 个 hex 字符。
     */
    private fun saltOf(activityId: Long): String =
        sha256Hex("classplus.env.v1|$activityId").take(32)

    private fun sha256Hex(input: String): String {
        val md = MessageDigest.getInstance("SHA-256")
        val bytes = md.digest(input.toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }

    /** `sha256(salt|mac)` 截断到 8 字节（16 个 hex 字符）—— 够区分，不必全长 */
    private fun hashMac(salt: String, mac: String): String =
        sha256Hex("$salt|${mac.lowercase()}").take(16)

    /**
     * WiFi 扫描结果。
     *
     * 用 `scanResults`（系统缓存）而不是主动 `startScan()`：
     * 主动扫描在 Android 9+ 被严格节流（前台 2 分钟 4 次），
     * 打卡时立刻调用大概率直接返回 false。系统缓存里的结果通常就是
     * 最近一次扫描的（几十秒内），对"判断在哪个房间"完全够用。
     */
    private fun captureWifi(context: Context, salt: String): JSONArray {
        val out = JSONArray()
        try {
            if (context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) !=
                PackageManager.PERMISSION_GRANTED
            ) {
                return out
            }
            val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                ?: return out
            val results = wm.scanResults ?: return out
            results.asSequence()
                .filter { it.BSSID != null && it.level != 0 }
                .sortedByDescending { it.level }
                .take(WIFI_MAX)
                .forEach { r ->
                    out.put(
                        JSONObject()
                            .put("b", hashMac(salt, r.BSSID))
                            .put("r", r.level),
                    )
                }
        } catch (e: Exception) {
            WorkerLog.add(context, "env: wifi 采集失败 ${e.message}")
        }
        return out
    }

    /**
     * BLE 扫描窗口（约 [BLE_SCAN_MS] 毫秒），取最强的 [BLE_MAX] 个。
     *
     * 这里要的是"附近所有 BLE 设备"，不是预配置的某几个 MAC ——
     * 所以不能复用 `PresenceCollector`（那边按 targets 过滤，没配就是空）。
     */
    private suspend fun captureBle(context: Context, salt: String): JSONArray {
        val out = JSONArray()
        if (context.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return out
        }
        val adapter = (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
        if (adapter == null || !adapter.isEnabled) return out
        val scanner = adapter.bluetoothLeScanner ?: return out

        /** mac → 最强 RSSI（回调在 binder 线程写，主线程在超时后读，用并发容器） */
        val seen = java.util.concurrent.ConcurrentHashMap<String, Int>()
        val callback = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                val mac = result.device?.address ?: return
                val rssi = result.rssi
                val prev = seen[mac]
                if (prev == null || rssi > prev) seen[mac] = rssi
            }

            override fun onScanFailed(errorCode: Int) {
                // 静默：扫描失败不影响主流程
            }
        }

        try {
            val settings = ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES)
                .build()
            scanner.startScan(null, settings, callback)
            // 固定窗口；用超时包一层，避免某些 ROM 不回调导致永久挂起
            withTimeoutOrNull(BLE_SCAN_MS + 1_000) { delay(BLE_SCAN_MS) }
        } catch (e: Exception) {
            WorkerLog.add(context, "env: ble 扫描异常 ${e.message}")
        } finally {
            try {
                scanner.stopScan(callback)
            } catch (_: Exception) {
                // 已经停了
            }
        }

        seen.entries
            .sortedByDescending { it.value }
            .take(BLE_MAX)
            .forEach { (mac, rssi) ->
                out.put(JSONObject().put("b", hashMac(salt, mac)).put("r", rssi))
            }
        return out
    }

    /**
     * 最近一次已知位置。
     *
     * 室内常拿不到 GPS，所以这里**不主动请求定位** —— 只读系统缓存
     * （`getLastKnownLocation`），没有就算了。主动定位会弹权限、耗时，
     * 还可能在教室这种室内环境里得到一个几百米误差的点，反而污染数据。
     */
    private fun lastKnownLocation(context: Context): JSONObject? = try {
        if (context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            null
        } else {
            val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
            val loc = lm?.let { m ->
                listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
                    .mapNotNull { runCatching { m.getLastKnownLocation(it) }.getOrNull() }
                    .maxByOrNull { it.time }
            }
            if (loc == null) {
                null
            } else {
                JSONObject()
                    .put("lat", loc.latitude)
                    .put("lng", loc.longitude)
                    .apply {
                        // 服务端 schema 里 acc 是可省略但不可为 null；没有精度时干脆不传
                        if (loc.hasAccuracy()) put("acc", loc.accuracy.toDouble())
                    }
            }
        }
    } catch (e: Exception) {
        null
    }

    private fun isoNow(): String =
        java.time.Instant.now().toString()
}
