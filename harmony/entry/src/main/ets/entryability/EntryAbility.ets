import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';
import { BASE_HOST, APP_PATH_PREFIX } from '../common/Config';

/**
 * 鸿蒙入口 Ability。
 *
 * ## 它只做三件事
 *
 * 1. 建窗口、加载 `pages/Index`（真正的 WebView 在那里面）
 * 2. **解析深链**：`onCreate`（冷启动）与 `onNewWant`（热启动）都要解，
 *    只解 `onCreate` 的话"App 在后台时点链接"只会切回来，停在原页面
 * 3. 把解析出的路径放进 `AppStorage`，页面用 `@StorageLink` 消费
 *
 * ## 为什么路径要过两道校验
 *
 * 深链来自系统（任何应用都能发），所以：先比对 host，再要求是**站内相对路径**。
 * 否则 `classplus://open?path=https://evil.com` 就能把壳变成任意网页的浏览器。
 */
export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    this.applyDeepLink(want);
  }

  /**
   * 单实例模式下再次被唤起（`launchType: singleton`）。
   * 不重写这个方法，热启动的深链会**被系统丢掉**。
   */
  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    this.applyDeepLink(want);
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err: BusinessError) => {
      if (err.code) {
        console.error(`loadContent 失败：${err.code} ${err.message}`);
      }
    });
  }

  /**
   * 解析 want → 站内相对路径 → AppStorage。
   *
   * 两种形式都认：
   *   · `https://classplus.example.com/app/signup`（系统打开链接）
   *   · `classplus://open?path=/signup`（网页里主动唤起）
   */
  private applyDeepLink(want: Want): void {
    const uri = want.uri;
    if (!uri) return;

    const path = this.pathFromUri(uri);
    if (!path) return;

    /* 空串也允许：表示回到首页 */
    AppStorage.setOrCreate<string>('cpOpenPath', path);
  }

  /**
   * 解析 uri。
   *
   * **不用 `URL`**：ArkTS 里没有浏览器那个全局 `URL`（编译器直接报
   * `Cannot find name 'URL'`），要走 `@kit.ArkTS` 的 `url.URL` 又得处理
   * `unknown` 类型。这里用两条正则，既没有依赖也不会引入 any ——
   * 深链格式是我们自己定的，固定得很。
   */
  private pathFromUri(uri: string): string | null {
    /* 自定义 scheme：classplus://open?path=/score */
    if (uri.startsWith('classplus://')) {
      const match = /[?&]path=([^&]*)/.exec(uri);
      if (!match || match[1].length === 0) return this.safePath('/');
      try {
        // 深链可由任意应用发出，畸形百分号编码不能让 Ability 崩溃
        return this.safePath(decodeURIComponent(match[1]));
      } catch (e) {
        return null;
      }
    }

    /* https：只认本站 + `/app` 前缀 */
    const web = /^https:\/\/([^/?#]+)(\/[^?#]*)?/i.exec(uri);
    if (!web) return null;
    const host = web[1].toLowerCase();
    if (host !== BASE_HOST) return null;
    const pathname = web[2] ?? '/';
    if (!pathname.startsWith(APP_PATH_PREFIX)) return null;
    const inner = pathname.slice(APP_PATH_PREFIX.length);
    return this.safePath(inner.length === 0 ? '/' : inner);
  }

  /** 只接受站内相对路径（`/x`，不能是 `//x`，不能含 `://`） */
  private safePath(path: string): string | null {
    if (!path.startsWith('/')) return null;
    if (path.startsWith('//')) return null;
    if (path.indexOf('://') >= 0) return null;
    return path;
  }
}
