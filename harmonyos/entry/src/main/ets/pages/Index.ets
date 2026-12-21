import web_webview from '@ohos.web.webview';
import common from '@ohos.app.ability.common';
import window from '@ohos.window';
import { ClassPlusBridge } from '../bridge/ClassPlusBridge';
import { DEFAULT_ORIGIN, isAllowedInWebView, isTrustedAppUrl } from '../router/DeepLinkRouter';

/**
 * ClassPlus HarmonyOS NEXT 主宿主页面（ArkWeb 容器）。
 *
 * 关键保障：
 * 1. 仅在 `IN_APP_HOSTS` 暴露 `ClassPlusNative` JavaScriptProxy；
 * 2. 拦截非白名单外链，防止 SSO 以外的第三方页面在壳内劫持会话；
 * 3. 返回键优先执行前端 `window.__cpBack()` 协议，其次 WebView 回退。
 */
@Entry
@Component
struct Index {
  private readonly controller: web_webview.WebviewController = new web_webview.WebviewController();
  private currentUrl: string = DEFAULT_ORIGIN;
  private bridge?: ClassPlusBridge;

  aboutToAppear(): void {
    const ctx = getContext(this) as common.UIAbilityContext;
    this.bridge = new ClassPlusBridge(ctx, () => this.currentUrl);
    void window.getLastWindow(ctx).then((win) => {
      this.bridge?.attachWindow(win);
    });
  }

  onBackPress(): boolean {
    if (isTrustedAppUrl(this.currentUrl)) {
      this.controller.runJavaScript('Boolean(window.__cpBack && window.__cpBack())')
        .then((consumed) => {
          if (consumed !== 'true' && this.controller.accessBackward()) {
            this.controller.backward();
          }
        })
        .catch(() => {
          if (this.controller.accessBackward()) this.controller.backward();
        });
      return true;
    }
    if (this.controller.accessBackward()) {
      this.controller.backward();
      return true;
    }
    return false;
  }

  build() {
    Column() {
      Web({ src: DEFAULT_ORIGIN, controller: this.controller })
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .databaseAccess(true)
        .geolocationAccess(true)
        .fileAccess(false)
        .javaScriptProxy({
          object: this.bridge!,
          name: 'ClassPlusNative',
          methodList: [
            'getBridgeVersion',
            'isTrustedOrigin',
            'getDeviceInfo',
            'getAppInfo',
            'getSafeAreaInsets',
            'keepScreenOn',
            'setScreenBrightness',
            'openExternal',
            'shareText',
            'refreshWidgetsNow',
          ],
          controller: this.controller,
        })
        .onPageBegin((event) => {
          if (event?.url) {
            this.currentUrl = event.url;
          }
        })
        .onLoadIntercept((event) => {
          const targetUrl = event?.data?.getRequestUrl() ?? '';
          if (!targetUrl) return false;
          if (isAllowedInWebView(targetUrl)) {
            return false;
          }
          this.bridge?.openExternal(targetUrl);
          return true;
        })
        .width('100%')
        .height('100%')
    }
    .width('100%')
    .height('100%')
  }
}
