package cn.lizishuo.classplus

import kotlinx.coroutines.launch

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.provider.CalendarContract

/**
 * 课表写入系统日历。
 *
 * ## 为什么"写则写，不能就藏"
 *
 * 用户要的是"课表能出现在我的日历里"。能写就写；写不了（没权限、
 * 厂商限制）就**把入口收起来**，而不是弹一个永远失败的按钮 ——
 * 后者比没有这个功能更糟。网页侧靠 `calendarStatus()` 的
 * `granted` 决定是否展示。
 *
 * ## 为什么用 `CALENDAR_ID` 而不是逐条 insert
 *
 * 反复同步会堆出一堆重复事件。这里用 `_ID` 绑定：
 * 首次同步建一个本地日历（`ClassPlus 课表`），之后按
 * `(calendarId, title, dtstart)` 去重 upsert。
 * 删课表时只删自己那个日历，不动用户原有的。
 */
object CalendarSync {

    private const val PREFS = "cp_app"
    private const val KEY_ENABLED = "calendar_enabled"
    private const val KEY_CALENDAR_ID = "calendar_local_id"
    private const val KEY_LAST_SYNC = "calendar_last_sync"
    private const val REQ_PERMISSION = 7301

    fun isEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ENABLED, false)

    fun setEnabled(context: Context, on: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean(KEY_ENABLED, on).apply()
        if (!on) removeCalendar(context)
    }

    fun lastSyncAt(context: Context): Long =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(KEY_LAST_SYNC, 0L)

    fun hasPermission(context: Context): Boolean =
        context.checkSelfPermission(Manifest.permission.WRITE_CALENDAR) == PackageManager.PERMISSION_GRANTED &&
            context.checkSelfPermission(Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED

    fun requestPermissionIfNeeded(activity: MainActivity) {
        if (hasPermission(activity)) return
        activity.requestPermissions(
            arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR),
            REQ_PERMISSION,
        )
    }

    /**
     * 同步课表。
     *
     * 数据来源是网页的 `/api/timetable`。原生只做"把网页算好的周课表
     * 落到系统日历"这一件事 —— 不在原生重算周次与调课，
     * 那会立刻变成两套逻辑打架。
     */
    fun syncNow(context: Context, manual: Boolean) {
        if (!isEnabled(context) || !hasPermission(context)) return
        val app = context.applicationContext
        AppScope.io.launch {
            try {
                val json = ApiClient.getJson(app, "/api/timetable") ?: return@launch
                // `/api/timetable` 返回的是 `{ days: [{ date, slots: [...] }] }`，
                // 每天一组的整周课表；每节课的字段是 `name` + `timeText`（没有
                // 顶层 slots，也没有 startMs/endMs）。原来的读法恒为 null，
                // 日历同步从未真正写入过任何一节课。
                val days = json.optJSONArray("days") ?: return@launch
                val calendarId = ensureCalendar(context)
                if (calendarId <= 0) {
                    WorkerLog.add(context, "calendar: 无法创建本地日历")
                    return@launch
                }
                var written = 0
                for (d in 0 until days.length()) {
                    val day = days.optJSONObject(d) ?: continue
                    val date = day.optString("date")
                    val slots = day.optJSONArray("slots") ?: continue
                    for (i in 0 until slots.length()) {
                        val s = slots.optJSONObject(i) ?: continue
                        if (s.optBoolean("cancelled", false)) continue
                        if (upsertSlot(context, calendarId, date, s)) written += 1
                    }
                }
                context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                    .putLong(KEY_LAST_SYNC, System.currentTimeMillis()).apply()
                WorkerLog.add(context, "calendar: 同步 $written 节")
            } catch (e: Exception) {
                WorkerLog.add(context, "calendar: 同步失败 ${e.message}")
            }
        }
    }

    /** 找一个自己的本地日历，没有就建一个 */
    private fun ensureCalendar(context: Context): Long {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val saved = prefs.getLong(KEY_CALENDAR_ID, -1L)
        if (saved > 0) {
            // 校验还在（用户可能手动删了）
            val exists = context.contentResolver.query(
                ContentUris.withAppendedId(CalendarContract.Calendars.CONTENT_URI, saved),
                arrayOf(CalendarContract.Calendars._ID),
                null, null, null,
            )?.use { it.moveToFirst() } ?: false
            if (exists) return saved
        }

        val account = "classplus@local"
        // 先清理同名的旧日历，避免重复
        context.contentResolver.delete(
            CalendarContract.Calendars.CONTENT_URI,
            "${CalendarContract.Calendars.ACCOUNT_NAME} = ? AND ${CalendarContract.Calendars.ACCOUNT_TYPE} = ?",
            arrayOf(account, CalendarContract.ACCOUNT_TYPE_LOCAL),
        )

        val values = ContentValues().apply {
            put(CalendarContract.Calendars.ACCOUNT_NAME, account)
            put(CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
            put(CalendarContract.Calendars.NAME, "ClassPlus 课表")
            put(CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, "ClassPlus 课表")
            put(CalendarContract.Calendars.CALENDAR_COLOR, 0xFF1D4ED8.toInt())
            put(CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL, CalendarContract.Calendars.CAL_ACCESS_OWNER)
            put(CalendarContract.Calendars.OWNER_ACCOUNT, account)
            put(CalendarContract.Calendars.CALENDAR_TIME_ZONE, "Asia/Shanghai")
            put(CalendarContract.Calendars.SYNC_EVENTS, 1)
        }
        // 本地日历必须带 CALLER_IS_SYNCADAPTER 才能建
        val uri = CalendarContract.Calendars.CONTENT_URI.buildUpon()
            .appendQueryParameter(CalendarContract.CALLER_IS_SYNCADAPTER, "true")
            .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_NAME, account)
            .appendQueryParameter(CalendarContract.Calendars.ACCOUNT_TYPE, CalendarContract.ACCOUNT_TYPE_LOCAL)
            .build()

        val id = context.contentResolver.insert(uri, values)?.let { ContentUris.parseId(it) } ?: -1L
        if (id > 0) prefs.edit().putLong(KEY_CALENDAR_ID, id).apply()
        return id
    }

    /**
     * 写一节课。
     *
     * 去重键：`(calendarId, title, dtstart)`。同一节课反复同步不会堆重复。
     * 返回 true 表示这次真的写入/更新了。
     */
    private fun upsertSlot(
        context: Context,
        calendarId: Long,
        date: String,
        slot: org.json.JSONObject,
    ): Boolean {
        val title = slot.optString("name").ifBlank { slot.optString("courseName") }
            .ifBlank { slot.optString("title") }
        if (title.isBlank()) return false
        val window = slotWindow(date, slot) ?: return false
        val startMs = window.first
        val endMs = window.second

        val where = "${CalendarContract.Events.CALENDAR_ID} = ? AND " +
            "${CalendarContract.Events.TITLE} = ? AND ${CalendarContract.Events.DTSTART} = ?"
        val args = arrayOf(calendarId.toString(), title, startMs.toString())

        val exists = context.contentResolver.query(
            CalendarContract.Events.CONTENT_URI,
            arrayOf(CalendarContract.Events._ID),
            where, args, null,
        )?.use { it.moveToFirst() } ?: false

        if (exists) return false // 已经有了，不改（用户可能手动改过时间）

        val values = ContentValues().apply {
            put(CalendarContract.Events.CALENDAR_ID, calendarId)
            put(CalendarContract.Events.TITLE, title)
            put(CalendarContract.Events.DESCRIPTION, slot.optString("location"))
            put(CalendarContract.Events.EVENT_LOCATION, slot.optString("location"))
            put(CalendarContract.Events.DTSTART, startMs)
            put(CalendarContract.Events.DTEND, endMs)
            put(CalendarContract.Events.EVENT_TIMEZONE, "Asia/Shanghai")
            put(CalendarContract.Events.HAS_ALARM, 1)
        }
        val result = context.contentResolver.insert(CalendarContract.Events.CONTENT_URI, values)
        if (result != null) {
            val eventId = ContentUris.parseId(result)
            // 提前 10 分钟提醒
            val reminder = ContentValues().apply {
                put(CalendarContract.Reminders.EVENT_ID, eventId)
                put(CalendarContract.Reminders.MINUTES, 10)
                put(CalendarContract.Reminders.METHOD, CalendarContract.Reminders.METHOD_ALERT)
            }
            try {
                context.contentResolver.insert(CalendarContract.Reminders.CONTENT_URI, reminder)
            } catch (e: Exception) {
                // 提醒失败不影响事件本体
            }
            return true
        }
        return false
    }

    /**
     * 一节课的起止毫秒。
     *
     * 优先用 `startMs/endMs`（若将来接口补了这两个字段）；当前接口只给
     * `date`（来自 days[]）与 `timeText`（如 `09:55-12:20`），按学校时区
     * Asia/Shanghai 拼成时间点。
     */
    private fun slotWindow(date: String, slot: org.json.JSONObject): Pair<Long, Long>? {
        val rawStart = slot.optLong("startMs", 0L)
        val rawEnd = slot.optLong("endMs", 0L)
        if (rawStart > 0 && rawEnd > rawStart) return rawStart to rawEnd

        if (date.isBlank()) return null
        val parts = slot.optString("timeText").split("-")
        if (parts.size != 2) return null
        return try {
            val zone = java.time.ZoneId.of("Asia/Shanghai")
            val day = java.time.LocalDate.parse(date)
            val format = java.time.format.DateTimeFormatter.ofPattern("H:mm")
            val start = java.time.LocalTime.parse(parts[0].trim(), format)
            val end = java.time.LocalTime.parse(parts[1].trim(), format)
            val startMs = java.time.LocalDateTime.of(day, start).atZone(zone).toInstant().toEpochMilli()
            val endMs = java.time.LocalDateTime.of(day, end).atZone(zone).toInstant().toEpochMilli()
            if (endMs <= startMs) null else startMs to endMs
        } catch (e: Exception) {
            null
        }
    }

    private fun removeCalendar(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val id = prefs.getLong(KEY_CALENDAR_ID, -1L)
        if (id <= 0) return
        try {
            context.contentResolver.delete(
                ContentUris.withAppendedId(CalendarContract.Calendars.CONTENT_URI, id),
                null, null,
            )
        } catch (e: Exception) {
            // 没权限就算了
        }
        prefs.edit().remove(KEY_CALENDAR_ID).apply()
    }
}
