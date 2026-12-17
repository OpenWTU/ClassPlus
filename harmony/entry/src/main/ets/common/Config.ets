/**
 * 鸿蒙壳的编译期配置。
 *
 * 这里**故意不读服务端 `/app/config`**：那份配置解决的是"线上开关"，
 * 而这里的 BASE_URL 决定"这个壳连哪个环境"，属于构建产物的一部分。
 * 混在一起会出现"开关能把人指到测试环境"这类事故。
 */
export const BASE_HOST: string = 'classplus.example.com';

/** 页面入口（与 Android 壳、PWA 的 start_url 一致） */
export const BASE_URL: string = `https://${BASE_HOST}/`;

/**
 * 允许桥方法生效的 host 白名单。
 *
 * 与 Android 的 `isTrustedPage()` 同一职责：WebView 可能被导航到第三方页，
 * 而 `javaScriptProxy` 注入的对象在**所有**页面可见 —— 必须由壳按当前 URL 自证。
 */
export const TRUSTED_HOSTS: string[] = [BASE_HOST];

/**
 * 统一认证域名：只用于导航白名单（SSO 留在壳内完成 302 闭环），
 * **绝不**进入 TRUSTED_HOSTS —— IdP 页面不能拿到原生桥。
 * 与 Android 的 IN_APP_HOSTS / SSO_NAV_HOSTS 分离一致。
 */
export const SSO_NAV_HOSTS: string[] = ['sso.example.com'];

/** 桥版本。网页侧要求 ≥ 1 才认可桥；Android 目前是 2。 */
export const BRIDGE_VERSION: number = 2;

/** 深链前缀：https 形式只认 `/app/...`，根路径归 PWA */
export const APP_PATH_PREFIX: string = '/app';
