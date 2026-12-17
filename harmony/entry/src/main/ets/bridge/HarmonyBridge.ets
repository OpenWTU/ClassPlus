import { webview } from '@kit.ArkWeb';
import { common, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';
import { BASE_HOST, BRIDGE_VERSION, TRUSTED_HOSTS } from '../common/Config';

/**
 * 网页侧使用的原生桥（`window.ClassPlusNative`）。
 *
 * ## 与 Android 的关系
 *
 * 方法名、返回形状**刻意与 `JsBridge.kt` 保持一致**，因为网页侧只有一份
 * `lib/capability/bridge.ts`，它不认识"这是安卓还是鸿蒙"。
 * 唯一新增的是 `hostKind()` —— 壳自报种类，让网页把 `harmony_shell`
 * 与 `android_shell` 分开（深链格式、推送通道、日历能力都不同）。
 *
 * ## 可信性（fail-closed）
 *
 * `isTrusted()` 由壳按**当前页面 URL 的 host** 判定。网页侧要求
 * `bridgeVersion() >= 1 && isTrusted() === true` 才使用桥，
 * 否则整条能力链退化成浏览器路径 —— 所以这里绝不能"默认 true"。
 *
 * ## 线程
 *
 * ArkWeb 的 `javaScriptProxy` 回调运行在**非 UI 线程**。
 * 需要动 UI（导航、弹窗、权限）时必须切回主线程，否则会崩或静默失败。
 */
export class HarmonyBridge {
  private readonly controller: webview.WebviewController;
  private readonly context: common.UIAbilityContext;
  /** 当前页面 URL，由页面在 onPageBegin/onPageEnd 时回写 */
  private currentUrl: string = '';

  constructor(controller: webview.WebviewController, context: common.UIAbilityContext) {
    this.controller = controller;
    this.context = context;
  }

  /** 页面导航后由 Index.ets 调用 */
  setCurrentUrl(url: string): void {
    this.currentUrl = url;
  }

  /* ------------------------------------------------------------ 可信性 */

  private hostOf(url: string): string {
    // 只认 https：本站页面全部走 HTTPS，放行 http 会让同 host 的明文页面
    // 也能拿到桥（usesCleartextTraffic=false 是 Android 的防线，鸿蒙侧要靠这里）。
    const match = /^https:\/\/([^/:?#]+)/i.exec(url);
    return match ? match[1].toLowerCase() : '';
  }

  private trusted(): boolean {
    const host = this.hostOf(this.currentUrl);
    return host.length > 0 && TRUSTED_HOSTS.indexOf(host) >= 0;
  }

  /* ------------------------------------------------------------ 契约方法 */

  bridgeVersion(): number {
    return BRIDGE_VERSION;
  }

  isTrusted(): boolean {
    return this.trusted();
  }

  /**
   * 壳自报宿主种类。
   *
   * 网页侧 `detectHost()` 读到 `'harmony_shell'` 后，会把
   * "在壳里"的通用逻辑（返回键、下载、定位、SW 不注册）都走原生路径，
   * 而平台相关的那三件事（推送通道、日历、深链 extra）各自处理。
   */
  hostKind(): string {
    return 'harmony_shell';
  }

  appInfo(): string {
    if (!this.trusted()) return '{}';
    return JSON.stringify({
      bridgeVersion: BRIDGE_VERSION,
      platform: 'harmony',
      // 网页 isAppInfo() 要求 versionCode(number) 与 versionName(string)，
      // 缺这两个字段会让 appInfo 解析成 null、设置页读不到版本号。
      versionCode: 100,
      versionName: '1.0.0',
      packageName: 'cn.lizishuo.classplus.huawei',
      baseUrl: `https://${BASE_HOST}/`,
      appVersionName: '1.0.0',
      appVersionCode: 100,
      osVersion: '5.0.0',
    });
  }

  deviceInfo(): string {
    if (!this.trusted()) return '{}';
    /*
      v0 只给"能用来做设备指纹"的最小集合。
      真正的型号/序列号在鸿蒙上有权限门槛（`ohos.permission.sec.ACCESS_UDID` 等），
      MVP 阶段不申请，避免安装时多一条敏感权限提示。
    */
    return JSON.stringify({
      platform: 'harmony',
      brand: 'HarmonyOS',
      model: 'unknown',
    });
  }

  getSafeAreaInsets(): string {
    /*
      网页侧用它给底栏留位（壳内 `env(safe-area-inset-*)` 恒为 0）。
      v0 先由 ArkWeb 自己的键盘/安全区适配兜住，这里返回零值占位 ——
      真机上如果底栏被手势条压住，再补 `window.getWindowAvoidArea()`。
    */
    return JSON.stringify({ top: 0, right: 0, bottom: 0, left: 0, keyboard: 0 });
  }

  /**
   * 主题跟随网页自身。
   *
   * 第一版想用 `controller.setDarkMode(WebDarkModeOptions)` —— 那是
   * **API 20 才有的接口**，在 5.0.0(12) 的 SDK 里根本没有
   * （编译器报 `Namespace 'webview' has no exported member 'WebDarkModeOptions'`）。
   *
   * 而且网页侧本来就有完整的主题系统（`data-theme` + localStorage），
   * 壳再去改一遍只会打架。这里直接返回 true 表示"已受理"，实际由网页负责。
   */
  setColorScheme(dark: boolean): boolean {
    return this.trusted();
  }

  setKeepAwake(mode: boolean | string): boolean {
    if (!this.trusted()) return false;
    /*
      签到码页/大屏页需要屏幕常亮。

      `UIAbilityContext` **没有** windowStage 属性（我第一版写错了，编译直接挂），
      要拿窗口只能走 `window.getLastWindow(context)`，而且是异步的。
      这里 fire-and-forget：返回 true 表示"已受理"，失败不影响页面
      （网页侧还有 Wake Lock 兜底）。
    */
    // 网页传的是布尔值（setKeepAwake(on)），不能只按字符串 'off' 判断，
    // 否则 keepAwake(false) 会被当成 true，屏幕常亮永远不释放。
    const on = typeof mode === 'boolean'
      ? mode
      : !(mode === 'off' || mode === 'false' || mode === '0');
    window.getLastWindow(this.context)
      .then((win: window.Window) => win.setWindowKeepScreenOn(on))
      .catch((err: BusinessError) => {
        console.warn(`setWindowKeepScreenOn 失败：${err.code}`);
      });
    return true;
  }

  openExternal(url: string): boolean {
    if (!this.trusted()) return false;
    /*
      v0：交给系统浏览器（`ohos.want.action.viewData`）。
      注意只允许 http/https —— 与网页侧 `safeExternalTarget()` 同一道防线，
      不能因为壳里"反正走系统"就放行 `tel:` / `file:`。
    */
    if (!/^https?:\/\//i.test(url)) return false;
    const want: Want = {
      action: 'ohos.want.action.viewData',
      entities: ['entity.system.browsable'],
      uri: url,
    };
    this.context.startAbility(want).catch((err: BusinessError) => {
      console.warn(`startAbility 失败：${err.code}`);
    });
    return true;
  }

  /**
   * 网页要求"在 App 内打开某个路径"（深链的壳内实现）。
   *
   * 与 Android 的 `open_path` extra 等价：只接受**站内相对路径**，
   * 否则 `classplus://open?path=https://evil.com` 就能把壳当浏览器用。
   */
  openPath(path: string): boolean {
    if (!this.trusted()) return false;
    if (!path.startsWith('/') || path.startsWith('//') || path.indexOf('://') >= 0) return false;
    try {
      this.controller.loadUrl(`https://${BASE_HOST}${path}`);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 会话接管：网页把 access token 交给壳，壳用于后台刷新/提醒。
   *
   * v0 只保存到内存（进程退出即失效），因为 Push Kit 还没接入；
   * 接入后改为写入 Preferences 并在后台任务里使用。
   */
  private sessionToken: string = '';

  adoptSession(token: string, reqId: string): void {
    if (!this.trusted()) return;
    this.sessionToken = token;
    /*
      网页侧不依赖回调（只判断"调用有没有抛"），这里仍然回一条，
      便于将来壳需要告知"接管失败"时不用改协议。
      事件名必须是网页 events.ts 注册过的 `__cpNative.session`。
    */
    const payload = JSON.stringify({ reqId: reqId, ok: true });
    this.evalJs(`window.__cpNative && window.__cpNative.session && window.__cpNative.session(${payload});`);
  }

  /* ------------------------------------------------------------ 尚未实现 */

  /**
   * 扫码（v0 未实现）。
   *
   * 网页侧已经有降级路径：调不到就用口令/让班委代签，
   * 所以这里**明确返回失败**，而不是返回一个看似成功的空结果。
   */
  startScan(): string {
    return JSON.stringify({ ok: false, reason: 'harmony_scan_todo' });
  }

  /** 文件选择（v0 未实现）：返回失败让网页退回 `<input type=file>` */
  pickFile(reqId: string, accept: string, multiple: boolean): void {
    // 与 Android 的 filePicked 事件同契约（空列表 = 取消/不可用），
    // 旧的回调名网页上不存在，调用方要一直等到 5 分钟超时。
    const payload = JSON.stringify({ reqId: reqId, uris: [], names: [] });
    this.evalJs(`window.__cpNative && window.__cpNative.filePicked && window.__cpNative.filePicked(${payload});`);
  }

  /** 下载（v0 未实现）：网页会退回浏览器下载 */
  downloadFile(reqId: string, url: string, name: string): void {
    const payload = JSON.stringify({ reqId: reqId, ok: false, error: 'harmony_download_todo' });
    this.evalJs(`window.__cpNative && window.__cpNative.download && window.__cpNative.download(${payload});`);
  }

  private evalJs(script: string): void {
    try {
      this.controller.runJavaScript(script);
    } catch (e) {
      /* 页面已销毁时 runJavaScript 会抛，忽略即可 */
    }
  }
}
