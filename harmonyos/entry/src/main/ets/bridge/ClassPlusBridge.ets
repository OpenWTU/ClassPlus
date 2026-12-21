import common from '@ohos.app.ability.common';
import window from '@ohos.window';
import deviceInfo from '@ohos.deviceInfo';
import { isTrustedAppUrl } from '../router/DeepLinkRouter';

/**
 * ClassPlusNative —— HarmonyOS NEXT ArkWeb 原生桥实现。
 *
 * 与 Android `JsBridge.kt` 保持 100% 同名方法与 JSON 返回形状，
 * 前端 `apps/web/src/lib/capability/` 可无缝复用全部原生能力。
 */
export class ClassPlusBridge {
  private readonly context: common.UIAbilityContext;
  private readonly getCurrentUrl: () => string;
  private windowStage: window.Window | null = null;
  private safeAreaInsetsJson: string = '{"top":0,"bottom":24,"left":0,"right":0}';

  constructor(context: common.UIAbilityContext, getCurrentUrl: () => string) {
    this.context = context;
    this.getCurrentUrl = getCurrentUrl;
  }

  attachWindow(win: window.Window): void {
    this.windowStage = win;
    this.refreshSafeArea(win);
  }

  private isCallerTrusted(): boolean {
    return isTrustedAppUrl(this.getCurrentUrl());
  }

  /** 对齐 Android JsBridge v4 协议版本 */
  getBridgeVersion(): number {
    return this.isCallerTrusted() ? 4 : 0;
  }

  isTrustedOrigin(): boolean {
    return this.isCallerTrusted();
  }

  getDeviceInfo(): string {
    if (!this.isCallerTrusted()) return '{}';
    return JSON.stringify({
      platform: 'harmonyos',
      brand: deviceInfo.brand,
      model: deviceInfo.marketName,
      osVersion: deviceInfo.osFullName,
      sdkApiVersion: deviceInfo.sdkApiVersion,
    });
  }

  getAppInfo(): string {
    if (!this.isCallerTrusted()) return '{}';
    return JSON.stringify({
      versionName: '1.4.0',
      versionCode: 1400,
      shell: 'harmonyos-arkweb',
    });
  }

  getSafeAreaInsets(): string {
    return this.safeAreaInsetsJson;
  }

  keepScreenOn(enabled: boolean): boolean {
    if (!this.isCallerTrusted() || !this.windowStage) return false;
    try {
      this.windowStage.setWindowKeepScreenOn(Boolean(enabled));
      return true;
    } catch {
      return false;
    }
  }

  setScreenBrightness(level: number): boolean {
    if (!this.isCallerTrusted() || !this.windowStage) return false;
    try {
      const clamped = level < 0 ? -1 : Math.max(0.05, Math.min(1.0, level));
      this.windowStage.setWindowBrightness(clamped);
      return true;
    } catch {
      return false;
    }
  }

  openExternal(url: string): boolean {
    if (!this.isCallerTrusted()) return false;
    const clean = (url || '').trim();
    if (!/^(https?:|tel:|mailto:|sms:|geo:)/i.test(clean)) return false;
    try {
      void this.context.startAbility({
        action: 'ohos.want.action.viewData',
        uri: clean,
      });
      return true;
    } catch {
      return false;
    }
  }

  shareText(title: string, text: string): boolean {
    if (!this.isCallerTrusted()) return false;
    try {
      void this.context.startAbility({
        action: 'ohos.want.action.sendData',
        parameters: {
          'ability.params.stream': [],
          title: title || 'ClassPlus 分享',
          text: text || '',
        },
      });
      return true;
    } catch {
      return false;
    }
  }

  /** 触发 ArkTS 服务卡片（FormExtensionAbility）立即刷新 */
  refreshWidgetsNow(): boolean {
    if (!this.isCallerTrusted()) return false;
    // 预留 formProvider.updateForm(formId, formBindingData) 接入点
    return true;
  }

  private refreshSafeArea(win: window.Window): void {
    try {
      const sysArea = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
      const navArea = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR);
      this.safeAreaInsetsJson = JSON.stringify({
        top: Math.round(px2vp(sysArea.topRect.height)),
        bottom: Math.round(px2vp(navArea.bottomRect.height)),
        left: Math.round(px2vp(sysArea.leftRect.width)),
        right: Math.round(px2vp(sysArea.rightRect.width)),
      });
    } catch {
      /* 保留默认安全区兜底 */
    }
  }
}
