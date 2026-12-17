package cn.lizishuo.classplus

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 到场证据采集器。
 *
 * ## 采集边界（这是整个功能能被接受的前提）
 *
 * **只采集服务端给的时间窗**（`GET /checkin/presence/windows`）。
 * 窗口外一行不采、一个字节不传。窗口 = 签到开放前 1 分钟到签退关闭。
 * 也就是说：一节课 45 分钟，采集只发生在两头各十几分钟。
 * 不上课的时候，这个类不做任何事。
 *
 * ## 采什么
 *
 * | 信号 | 怎么来 | 意义 |
 * |---|---|---|
 * | WiFi 指纹 | 扫描结果里有没有教室路由器的 BSSID | 同一层楼才扫得到 |
 * | BLE 信标 | 扫描结果里有没有教室信标 MAC + RSSI | 几米内才收得到，最强 |
 * | GPS | 与围栏圆心的最近距离 | 只用来判"明显不在" |
 *
 * ## 采什么不采
 *
 * 不采 SSID 名称（能看出"某某家"）、不采连接过的网络、不采应用使用、
 * 不采通讯录。`getScanResults` 里 SSID 字段直接丢掉 —— 它对我们判断没用，
 * 但泄露的信息量很大。
 *
 * ## 节流
 *
 * Android 从 9 开始把前台 WiFi 扫描压到 **2 分钟 4 次**，
 * 后台更狠（30 分钟 1 次）。所以 `sampleIntervalSec` 默认 30 秒 ——
 * 正好是节流上限，再快 `startScan()` 直接返回 false。
 * 也不做"连续扫描"的对抗（那要靠 `WifiManager.startLocalOnlyHotspot` 之类，
 * 会明显耗电且需要额外权限）。
 */
object PresenceCollector {

    /** 本窗口的累计状态（一个窗口结束就重置） */
    private class Acc {
        var activityId: String = ""
        var windowKind: String = "in"
        var startedAt: Long = 0
        var firstSeenAt: Long = 0
        var lastSeenAt: Long = 0
        var samples = 0
        var wifiHits = 0
        var wifiTotal = 0
        var bleHits = 0
        var bleBestRssi: Int? = null
        var bestDistM: Int? = null
        var gpsCount = 0
        val matchedBssids = LinkedHashSet<String>()
        var lastUploadAt = 0L
    }

    private var acc: Acc? = null

    /** 当前采集的窗口（来自服务端） */
    @Volatile
    private var window: JSONObject? = null

    private val handler = Handler(Looper.getMainLooper())
    private val running = AtomicBoolean(false)

    private var wifi: WifiManager? = null
    private var bleScanner: android.bluetooth.le.BluetoothLeScanner? = null
    private var bleCallback: ScanCallback? = null
    /** BLE 回调在 binder 线程写、主线程读，必须用并发容器 */
    private val bleSeen = ConcurrentHashMap<String, Int>() // mac → best rssi
    /** 定位监听器要留着引用，stop 时必须 removeUpdates，否则每次窗口都叠加一个 */
    private var geoListener: android.location.LocationListener? = null

    /** 上传间隔：本地攒 2 分钟再传，省流量也省服务端 upsert */
    private const val UPLOAD_EVERY_MS = 120_000L

    /* ------------------------------------------------------------------ 控制 */

    /**
     * 从服务端拉一次窗口，决定是否开始采集。
     *
     * 由 `PresenceForegroundService` 每 5 分钟调一次，
     * 以及 App 回到前台时调一次。
     */
    suspend fun refreshWindows(context: Context) {
        val json = ApiClient.getJson(context, "/api/checkin/presence/windows") ?: return
        val arr = json.optJSONArray("windows") ?: JSONArray()
        val now = System.currentTimeMillis()

        var active: JSONObject? = null
        for (i in 0 until arr.length()) {
            val w = arr.optJSONObject(i) ?: continue
            val from = parseIso(w.optString("collectFrom"))
            val until = parseIso(w.optString("collectUntil"))
            if (now in from..until) {
                active = w
                break
            }
        }

        if (active == null) {
            stop(context, reason = "窗口结束")
            return
        }
        start(context, active)
    }

    private fun start(context: Context, w: JSONObject) {
        val activityId = w.optString("activityId")
        val kind = w.optString("windowKind", "in")
        val current = window
        if (running.get() && current?.optString("activityId") == activityId &&
            current?.optString("windowKind") == kind
        ) {
            return // 同一个窗口已经在采
        }

        stop(context, reason = "切换窗口")
        window = w
        val a = Acc().apply {
            this.activityId = activityId
            windowKind = kind
            startedAt = System.currentTimeMillis()
        }
        acc = a

        // 权限不足就直接放弃采集（不是崩溃）—— 让网页提示用户去开权限
        if (!hasWifiPermission(context)) {
            WorkerLog.add(context, "presence: 缺少 WiFi 扫描权限，跳过")
        } else {
            wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        }

        if (hasBlePermission(context)) startBle(context) else WorkerLog.add(context, "presence: 缺少蓝牙扫描权限")
        if (hasLocationPermission(context)) startGeo(context) else WorkerLog.add(context, "presence: 缺少定位权限")

        running.set(true)
        scheduleTick(context)
        WorkerLog.add(context, "presence: 开始采集 $activityId/$kind")
    }

    fun stop(context: Context, reason: String = "手动停止") {
        if (!running.get() && acc == null) return
        running.set(false)
        handler.removeCallbacksAndMessages(null)
        stopBle()
        stopGeo(context)
        flush(context, force = true)
        acc = null
        window = null
        WorkerLog.add(context, "presence: 停止（$reason）")
    }

    fun isRunning(): Boolean = running.get()

    /* ------------------------------------------------------------------ 采样 */

    private fun scheduleTick(context: Context) {
        val intervalSec = window?.optInt("sampleIntervalSec", 30) ?: 30
        val task = object : Runnable {
            override fun run() {
                if (!running.get()) return
                tick(context)
                handler.postDelayed(this, intervalSec * 1000L)
            }
        }
        handler.postDelayed(task, 1000L) // 首采等 1 秒，给扫描器预热
    }

    private fun tick(context: Context) {
        val a = acc ?: return
        val w = window ?: return
        a.samples += 1
        val now = System.currentTimeMillis()
        if (a.firstSeenAt == 0L) a.firstSeenAt = now
        a.lastSeenAt = now

        sampleWifi(context, w, a)
        // BLE 是持续扫描的，tick 只负责把累积结果并入统计
        mergeBle(a, w)
        sampleGeo(context, w, a)

        if (now - a.lastUploadAt >= UPLOAD_EVERY_MS) flush(context, force = false)
    }

    @SuppressLint("MissingPermission")
    private fun sampleWifi(context: Context, w: JSONObject, a: Acc) {
        val wm = wifi ?: return
        if (!hasWifiPermission(context)) return
        try {
            // 节流：2 分钟 4 次。失败不影响后续（用上一次缓存结果）
            @Suppress("DEPRECATION")
            wm.startScan()
            @Suppress("DEPRECATION")
            val results = wm.scanResults ?: return
            val targets = macSet(w, "wifiBssids")
            if (targets.isEmpty()) return
            a.wifiTotal += results.size
            for (r in results) {
                val bssid = (r.BSSID ?: "").lowercase()
                if (bssid in targets) {
                    a.wifiHits += 1
                    if (a.matchedBssids.size < 8) a.matchedBssids.add(bssid)
                }
                // 注意：这里刻意不读 r.SSID —— 它对我们判断没用，但信息量大
            }
        } catch (e: Exception) {
            // 部分 ROM 上无定位权限时 getScanResults 抛 SecurityException
        }
    }

    /* -------------------------------------------------------------------- BLE */

    @SuppressLint("MissingPermission")
    private fun startBle(context: Context) {
        if (Build.VERSION.SDK_INT < 21) return
        val bm = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager ?: return
        val adapter: BluetoothAdapter = bm.adapter ?: return
        if (!adapter.isEnabled) {
            WorkerLog.add(context, "presence: 蓝牙未开启，跳过 BLE 采集")
            return
        }
        bleScanner = adapter.bluetoothLeScanner ?: return
        bleSeen.clear()

        val settings = ScanSettings.Builder()
            /*
             * BALANCED 而不是 LOW_LATENCY：
             * LOW_LATENCY 每秒都在收包，一节课下来 5–8% 电量；
             * 我们的信标是固定位置的，2 秒一次足够判定"在不在"。
             */
            .setScanMode(ScanSettings.SCAN_MODE_BALANCED)
            .build()

        val cb = object : ScanCallback() {
            override fun onScanResult(callbackType: Int, result: ScanResult) {
                val mac = result.device?.address?.lowercase() ?: return
                val rssi = result.rssi
                val prev = bleSeen[mac]
                if (prev == null || rssi > prev) bleSeen[mac] = rssi
            }

            override fun onScanFailed(errorCode: Int) {
                WorkerLog.add(context, "presence: BLE 扫描失败 code=$errorCode")
            }
        }
        bleCallback = cb
        try {
            bleScanner?.startScan(null, settings, cb)
        } catch (e: Exception) {
            WorkerLog.add(context, "presence: BLE 启动异常 ${e.message}")
        }
    }

    @SuppressLint("MissingPermission")
    private fun stopBle() {
        try {
            bleCallback?.let { bleScanner?.stopScan(it) }
        } catch (e: Exception) {
            // 扫描器可能已失效，忽略
        }
        bleCallback = null
        bleScanner = null
        bleSeen.clear()
    }

    private fun mergeBle(a: Acc, w: JSONObject) {
        val targets = macSet(w, "bleMacs")
        if (targets.isEmpty()) return
        for ((mac, rssi) in bleSeen) {
            if (mac in targets) {
                a.bleHits += 1
                a.bleBestRssi = maxOf(a.bleBestRssi ?: Int.MIN_VALUE, rssi)
            }
        }
        // 每轮并入后清掉，避免同一批结果被重复计数
        bleSeen.clear()
    }

    /* -------------------------------------------------------------------- 定位 */

    @SuppressLint("MissingPermission")
    private fun startGeo(context: Context) {
        val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return
        try {
            // 新窗口不能沿用上一个窗口的定位结果（可能已经是很久以前的位置）
            latestLocation = null
            // 只要粗定位：我们用不到高精度，粗定位更省电、室内更容易出结果
            val listener = object : android.location.LocationListener {
                override fun onLocationChanged(location: Location) {
                    noteLocation(location)
                }

                override fun onProviderEnabled(provider: String) {}
                override fun onProviderDisabled(provider: String) {}
                @Deprecated("兼容旧 API")
                override fun onStatusChanged(provider: String?, status: Int, extras: android.os.Bundle?) {}
            }
            geoListener = listener
            lm.requestLocationUpdates(
                LocationManager.NETWORK_PROVIDER,
                60_000L,
                0f,
                listener,
                Looper.getMainLooper(),
            )
        } catch (e: Exception) {
            geoListener = null
            WorkerLog.add(context, "presence: 定位启动失败 ${e.message}")
        }
    }

    private fun stopGeo(context: Context) {
        try {
            geoListener?.let { listener ->
                (context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager)
                    ?.removeUpdates(listener)
            }
        } catch (e: Exception) {
            // 监听器可能已随进程/服务失效，忽略
        }
        geoListener = null
        latestLocation = null
    }

    @Volatile
    private var latestLocation: Location? = null

    private fun noteLocation(location: Location) {
        latestLocation = location
    }

    private fun sampleGeo(context: Context, w: JSONObject, a: Acc) {
        val fence = w.optJSONObject("fence") ?: return
        val lat = fence.optDouble("lat", Double.NaN)
        val lng = fence.optDouble("lng", Double.NaN)
        if (lat.isNaN() || lng.isNaN()) return
        val loc = latestLocation ?: return
        a.gpsCount += 1
        val dist = distanceM(loc.latitude, loc.longitude, lat, lng).toInt()
        a.bestDistM = minOf(a.bestDistM ?: Int.MAX_VALUE, dist)
    }

    /* ------------------------------------------------------------------ 上报 */

    private fun flush(context: Context, force: Boolean) {
        val a = acc ?: return
        if (a.samples == 0) return
        val now = System.currentTimeMillis()
        if (!force && now - a.lastUploadAt < UPLOAD_EVERY_MS) return
        a.lastUploadAt = now

        val payload = JSONObject().apply {
            put("activityId", a.activityId)
            put("windowKind", a.windowKind)
            put("firstSeenAt", isoOf(if (a.firstSeenAt == 0L) a.startedAt else a.firstSeenAt))
            put("lastSeenAt", isoOf(if (a.lastSeenAt == 0L) now else a.lastSeenAt))
            put("sampleCount", a.samples)
            put("wifiHits", a.wifiHits)
            put("wifiTotal", a.wifiTotal)
            put("wifiMatched", JSONArray().apply { a.matchedBssids.take(8).forEach { put(it) } })
            put("bleHits", a.bleHits)
            a.bleBestRssi?.let { put("bleBestRssi", it) }
            a.bestDistM?.let { put("bestDistM", it) }
            put("gpsCount", a.gpsCount)
            put("deviceId", AppInfo.deviceId(context))
        }

        Thread {
            try {
                // flush() 不是 suspend，所以在这里用 runBlocking 把它桥接过去
                val ack = kotlinx.coroutines.runBlocking {
                    ApiClient.postJson(context, "/api/checkin/presence", payload)
                } ?: return@Thread
                val confidence = ack.optInt("confidence", 0)
                // 置信度够高时通知一次（每窗口只通知一次，靠时间戳去重）
                if (ack.optBoolean("suggestCheckin", false)) {
                    NotifyHelper.maybeSuggestCheckin(context, a.activityId, a.windowKind, confidence)
                }
            } catch (e: Exception) {
                WorkerLog.add(context, "presence: 上报失败 ${e.message}")
            }
        }.start()
    }

    /* ------------------------------------------------------------------ 工具 */

    private fun macSet(w: JSONObject, key: String): Set<String> {
        val arr = w.optJSONArray(key) ?: return emptySet()
        val out = HashSet<String>(arr.length())
        for (i in 0 until arr.length()) {
            out.add(arr.optString(i).trim().lowercase())
        }
        return out
    }

    private fun hasWifiPermission(context: Context): Boolean {
        val fine = context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
        if (fine != PackageManager.PERMISSION_GRANTED) return false
        if (Build.VERSION.SDK_INT >= 33) {
            return context.checkSelfPermission(Manifest.permission.NEARBY_WIFI_DEVICES) ==
                PackageManager.PERMISSION_GRANTED
        }
        return true
    }

    private fun hasBlePermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 31) {
            return context.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) ==
                PackageManager.PERMISSION_GRANTED
        }
        return context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun hasLocationPermission(context: Context): Boolean =
        context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED ||
            context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    private fun distanceM(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
        val r = 6_371_000.0
        val dLat = Math.toRadians(lat2 - lat1)
        val dLng = Math.toRadians(lng2 - lng1)
        val a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2)) *
            Math.sin(dLng / 2) * Math.sin(dLng / 2)
        return 2 * r * Math.asin(Math.min(1.0, Math.sqrt(a)))
    }

    private fun isoOf(ms: Long): String =
        java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", java.util.Locale.US)
            .apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
            .format(java.util.Date(ms))

    private fun parseIso(s: String): Long = try {
        java.time.Instant.parse(s).toEpochMilli()
    } catch (e: Exception) {
        0L
    }
}
