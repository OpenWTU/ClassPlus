package cn.lizishuo.classplus

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Android 控制中心快捷磁贴（Quick Settings Tile）。
 *
 * 用户将「ClassPlus 签到」添加到下拉快捷面板后，无论当前在哪个应用，
 * 一键点击即可直达 `/checkin` 页面完成扫码或自助签到。
 */
class CheckinQuickTileService : TileService() {

    override fun onStartListening() {
        super.onStartListening()
        val tile = qsTile ?: return
        val snapshot = WidgetData.read(applicationContext)
        val isAction = snapshot?.smallTone == "action" || snapshot?.smallTone == "late"
        tile.state = if (isAction) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        tile.label = "ClassPlus 签到"
        if (Build.VERSION.SDK_INT >= 29) {
            tile.subtitle = snapshot?.smallNote?.takeIf { it.isNotBlank() } ?: "一键直达签到"
        }
        tile.updateTile()
    }

    override fun onClick() {
        super.onClick()
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(MainActivity.EXTRA_OPEN_PATH, "/checkin")
        }
        if (Build.VERSION.SDK_INT >= 34) {
            val pi = PendingIntent.getActivity(
                this,
                7301,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            startActivityAndCollapse(pi)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }
}
