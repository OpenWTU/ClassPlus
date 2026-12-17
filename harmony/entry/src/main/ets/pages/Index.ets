import { webview } from '@kit.ArkWeb';
import { common, abilityAccessCtrl, Permissions } from '@kit.AbilityKit';
import { BASE_HOST, BASE_URL, SSO_NAV_HOSTS, TRUSTED_HOSTS } from '../common/Config';
import { HarmonyBridge } from '../bridge/HarmonyBridge';

/**
 * 唯一的页面：一个 WebView + 一个原生桥。
 *
 * ## 界面为什么不在 ArkTS 里写
 *
 * `apps/web` 是唯一界面实现（跨端方案的第 1 条原则）。这里如果重画一遍首页，
 * 就等于把已经修了几十轮的产品线复制一份，从此两边一起改。所以壳只负责
 * "把网页装进来 + 提供原生能力"。
 *
 * ## 返回键
 *
 * 网页内部有 `backStackDepth` 协议（`lib/capability/caps/back.ts`），
 * 有栈时先回网页，栈空了才退出 App —— 与 Android 壳一致。
 * v0 先用 WebView 自己的 `accessBackward()`，后续接 `__cpBack` 事件。
 */
@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: HarmonyBridge | null = null;

  /** 深链：由 EntryAbility 写入，页面消费后清空 */
  @StorageLink('cpOpenPath') @Watch('onOpenPathChanged') openPath: string = '';
  /** WebView 已加载完成，此时才允许通过桥跳转 */
  private pageReady: boolean = false;

  aboutToAppear(): void {
    const context = getContext(this) as common.UIAbilityContext;
    this.bridge = new HarmonyBridge(this.controller, context);
  }

  build() {
    Column() {
      Web({ src: BASE_URL, controller: this.controller })
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .fileAccess(false)
        .geolocationAccess(true)
        .mixedMode(MixedMode.None)
        .zoomAccess(false)
        .darkMode(WebDarkMode.Auto)
        .onPageBegin((event) => {
          /* 每次导航都回写当前 URL：桥的 isTrusted() 靠它判定 */
          this.pageReady = false;
          this.bridge?.setCurrentUrl(event.url);
        })
        .onPageEnd(() => {
          this.pageReady = true;
          this.consumeDeepLink();
        })
        .onControllerAttached(() => {
          this.bridge?.setCurrentUrl(BASE_URL);
        })
        /*
          站外链接不在壳内打开：与 Android 壳一致交给系统浏览器；
          非 http(s)（tel/mailto/自定义 scheme）一律拦截丢弃。页面仍只在可信域内拿桥。
        */
        .onLoadIntercept((event) => {
          const url: string = event.data.getRequestUrl();
          if (!url) return false;
          if (this.isTrustedUrl(url)) return false;
          if (/^https?:\/\//i.test(url)) this.bridge?.openExternal(url);
          return true;
        })
        /*
          网页 geolocation 请求：先申请系统运行时定位权限，用户授权且页面可信才放行，
          否则明确拒绝（之前没有任何授权流程，网页定位在鸿蒙上静默失败）。
        */
        .onGeolocationShow((event) => {
          const atManager = abilityAccessCtrl.createAtManager();
          const context = getContext(this) as common.UIAbilityContext;
          const permissions: Array<Permissions> = [
            'ohos.permission.APPROXIMATELY_LOCATION',
            'ohos.permission.LOCATION',
          ];
          atManager.requestPermissionsFromUser(context, permissions)
            .then((result) => {
              const allGranted = result.authResults.length > 0 &&
                result.authResults.every((code: number) => code === 0);
              event.geolocation.invoke(event.origin, allGranted && this.bridge?.isTrusted() === true, false);
            })
            .catch(() => {
              event.geolocation.invoke(event.origin, false, false);
            });
        })
        /*
          桥对象名与 Android 一致（`ClassPlusNative`），
          方法名一致，网页侧 `lib/capability/bridge.ts` 不需要任何平台分支。
        */
        .javaScriptProxy({
          object: this.bridge,
          name: 'ClassPlusNative',
          methodList: [
            'bridgeVersion',
            'isTrusted',
            'hostKind',
            'appInfo',
            'deviceInfo',
            'getSafeAreaInsets',
            'setColorScheme',
            'setKeepAwake',
            'openExternal',
            'openPath',
            'adoptSession',
            'startScan',
            'pickFile',
            'downloadFile',
          ],
          controller: this.controller,
        })
        .width('100%')
        .height('100%')
    }
    .width('100%')
    .height('100%')
  }

  /**
   * 返回键（系统手势 / 三键导航）。
   *
   * 返回 true = 事件已被消费（不退出 App）。规则与 Android 壳一致：
   * WebView 还能后退就先回网页，退到头了才让系统退出。
   * v0 用 WebView 自身的访问历史判断，后续接网页侧的 `__cpBack` 事件
   * （弹窗打开时也要拦一层，否则会直接退出，用户的输入就丢了）。
   */
  onBackPress(): boolean {
    try {
      if (this.controller.accessBackward()) {
        this.controller.backward();
        return true;
      }
    } catch (e) {
      /* 页面未加载完时访问历史接口会抛，忽略 */
    }
    return false;
  }

  /** 允许留在壳内加载的 https host：站内 + SSO 导航白名单（SSO 页拿不到桥，trusted() 仍只认站内） */
  private isTrustedUrl(url: string): boolean {
    const match = /^https:\/\/([^/:?#]+)/i.exec(url);
    if (!match) return false;
    const host = match[1].toLowerCase();
    return TRUSTED_HOSTS.indexOf(host) >= 0 || SSO_NAV_HOSTS.indexOf(host) >= 0;
  }

  /** 深链消费：只在页面加载完成后执行一次，然后清空避免重复跳转 */
  private onOpenPathChanged(): void {
    if (!this.openPath || !this.pageReady) return;
    this.consumeDeepLink();
  }

  private consumeDeepLink(): void {
    if (!this.openPath) return;
    const target = this.openPath;
    this.openPath = '';
    if (!this.bridge) return;
    this.bridge.openPath(target);
  }
}
