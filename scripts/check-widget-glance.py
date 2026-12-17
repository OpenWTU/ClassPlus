#!/usr/bin/env python3
"""
小组件（Glance）静态校验。

## 为什么换掉 check-remoteviews.py

小组件迁到 Jetpack Glance 之后，仓库里已经没有手写 RemoteViews 布局了，
原来那个「白名单校验」没有对象可查（`没有找到小组件布局` 直接非 0 退出，
反而会挡住发布）。RemoteViews 的坑（`<View>` 不支持、`setProgressDrawable`
不在白名单）已经不可能再犯 —— 现在没有那层代码了。

## 现在守住的三件事

1. 两个 `appwidget-provider` 的 `initialLayout` 必须指向 Glance 的加载布局。
   指回自己的布局不会崩，但会在首帧闪一下不真实的内容。
2. receiver 必须继承 `GlanceAppWidgetReceiver`（类名改名＝换组件身份，
   桌面上的旧实例会失效，改动必须是有意的）。
3. 仓库里不能再出现手写的小组件 drawable / layout —— 一旦出现，
   说明有人又在往回写 RemoteViews。

用法：

    python3 scripts/check-widget-glance.py
"""
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "android/app/src/main/res"
KOTLIN = ROOT / "android/app/src/main/java/cn/lizishuo/classplus"
MANIFEST = ROOT / "android/app/src/main/AndroidManifest.xml"

ANDROID_NS = "{http://schemas.android.com/apk/res/android}"

# 迁移前手写的那批资源，一个都不该再出现
FORBIDDEN_DRAWABLES = {
    "widget_bg", "widget_btn_bg", "widget_btn_ghost", "widget_btn_neutral",
    "widget_pill_bg", "widget_pill_blue", "widget_pill_green", "widget_pill_grey",
    "widget_pill_neutral", "widget_pill_orange", "widget_progress",
    "widget_rail_done", "widget_rail_idle",
}
FORBIDDEN_LAYOUTS = {
    "widget_checkin", "widget_checkin_small", "widget_checkin_small_preview",
}


def fail(msg: str) -> None:
    print(f"❌ {msg}")


def main() -> int:
    problems = 0

    infos = sorted(RES.glob("xml/widget_*_info.xml")) + sorted(RES.glob("xml/widget_*_glance_info.xml"))
    infos = sorted({p for p in infos if p.exists()})
    if not infos:
        fail("没有找到任何小组件 appwidget-provider 描述")
        return 1

    for info in infos:
        try:
            root = ET.parse(info).getroot()
        except ET.ParseError as e:
            fail(f"{info.name}: XML 解析失败 {e}")
            problems += 1
            continue
        initial = root.get(f"{ANDROID_NS}initialLayout", "")
        if "glance_default_loading_layout" not in initial:
            fail(f"{info.name}: initialLayout 必须指向 glance_default_loading_layout，实际 {initial!r}")
            problems += 1

    # receiver 必须是 GlanceAppWidgetReceiver
    manifest_text = MANIFEST.read_text(encoding="utf-8")
    # 按 <receiver> 分块找「带 appwidget.provider 元数据的那个」——
    # 不能只按类名里有没有 Widget 猜，Glance 的 receiver 叫
    # CheckinLargeGlanceReceiver，名字里根本没有 Widget。

    receivers = [
        re.search(r'android:name="\.([A-Za-z0-9_]+)"', chunk).group(1)
        for chunk in manifest_text.split("<receiver")[1:]
        if "android.appwidget.provider" in chunk
        for _ in [0]
        if re.search(r'android:name="\.([A-Za-z0-9_]+)"', chunk)
    ]
    if not receivers:
        fail("AndroidManifest 里没有小组件 receiver")
        problems += 1
    for name in receivers:
        src = KOTLIN / f"{name}.kt"
        if not src.exists():
            # 可能在别的文件里定义
            hits = list(KOTLIN.glob("*.kt"))
            body = "\n".join(p.read_text(encoding="utf-8") for p in hits)
        else:
            body = src.read_text(encoding="utf-8")
        if f"class {name}" not in body:
            fail(f"{name}: 源文件里找不到这个类")
            problems += 1
        elif "GlanceAppWidgetReceiver" not in body:
            fail(f"{name}: 必须继承 GlanceAppWidgetReceiver")
            problems += 1

    # 不该再出现手写资源
    for name in FORBIDDEN_DRAWABLES:
        if (RES / "drawable" / f"{name}.xml").exists():
            fail(f"drawable/{name}.xml 又出现了：小组件已迁 Glance，不要再手写 shape")
            problems += 1
    for name in FORBIDDEN_LAYOUTS:
        if (RES / "layout" / f"{name}.xml").exists():
            fail(f"layout/{name}.xml 又出现了：小组件布局应由 Glance 生成")
            problems += 1

    if problems:
        return 1
    print(f"✅ Glance 小组件检查通过（{len(infos)} 份 provider 描述、{len(receivers)} 个 receiver）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
