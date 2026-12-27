# ClassPlus Android R8 / ProGuard 规则
# 开启 minifyEnabled true + shrinkResources true 后的精确 keep 规则，
# 确保 WebView JsBridge、Jetpack Glance 小组件、WorkManager、OkHttp 与协程正常运作。

# 1. 保留所有 @JavascriptInterface 注解方法与 JsBridge 宿主类（网页通过反射名直接调用）
-keepattributes JavascriptInterface, *Annotation*, Signature, InnerClasses, EnclosingMethod
-keep class cn.lizishuo.classplus.JsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# 2. 保留 Android 四大组件、Glance 小组件与 WorkManager Worker
-keep public class * extends android.app.Activity
-keep public class * extends android.app.Service
-keep public class * extends android.content.BroadcastReceiver
-keep public class * extends android.content.ContentProvider
-keep public class * extends androidx.work.CoroutineWorker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}
-keep public class * extends androidx.work.Worker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}
-keep public class * extends androidx.glance.appwidget.GlanceAppWidget
-keep public class * extends androidx.glance.appwidget.GlanceAppWidgetReceiver

# 2.3 WorkManager 通过反射实例化 InputMerger（默认 OverwritingInputMerger；
#     合并输入时实例化 ArrayCreatingInputMerger）。R8 删掉无参构造会让
#     AsyncRequestWorker（Glance 小组件更新）直接失败、桌面卡片永远停在加载中。
-keep class * extends androidx.work.InputMerger { <init>(); }
-keep class androidx.work.OverwritingInputMerger { *; }
-keep class androidx.work.ArrayCreatingInputMerger { *; }

# 2.5 Room 数据库实现类由反射实例化（WorkManager 的 WorkDatabase_Impl）：
#     R8 会把无参构造当无用代码删掉，导致启动时 WorkManagerInitializer 崩
-keep class * extends androidx.room.RoomDatabase { <init>(); }

# 3. 保留 BuildConfig 与资源 R 字段
-keep class cn.lizishuo.classplus.BuildConfig { *; }

# 4. 保留 Kotlin 协程与 OkHttp 内部反射/平台探测类
# 3rd-party 编译期注解（tink 等库引用，运行时不需要）
-dontwarn com.google.errorprone.annotations.**

-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
-keepnames class kotlinx.coroutines.internal.MainDispatcherFactory {}
-keepnames class kotlinx.coroutines.CoroutineExceptionHandler {}
-keepclassmembers class kotlinx.coroutines.** {
    volatile <fields>;
}

# 5. 保留堆栈行号与文件名便于线上崩溃排查
-keepattributes SourceFile, LineNumberTable


# 6. 原生 WeChatQRCode 扫码套件（JNI/反射绑定，R8 不得裁掉）
-keep class org.opencv.** { *; }
-keep class com.king.opencv.** { *; }
-keep class com.king.wechat.qrcode.** { *; }
-keep class com.king.camera.scan.** { *; }
-keep class com.king.view.viewfinderview.** { *; }
-keep class androidx.camera.** { *; }
-dontwarn org.opencv.**
-dontwarn com.king.logx.**
