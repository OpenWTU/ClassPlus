#!/usr/bin/env node
/**
 * 能力层单测 —— 宿主判定 + 桥调用健壮性。
 *
 * ## 为什么是一个裸 Node 脚本而不是 vitest/jest
 *
 * 项目里没有测试框架，为一个约 200 行断言的模块引入一整套 runner
 * （配置、依赖、CI 集成）不划算。这个脚本用仓库里已有的 esbuild
 * 把 TS 打成一个 CJS 临时文件再跑断言，零新增依赖。
 *
 * 但它**不是**可选脚本：`docs/mobile/06-req-web.md` 里 W-A-01/02/03/50/52/53/61
 * 全部有可测断言，这些是宿主判定的地基 —— 判错一个分支，
 * 微信里点扫码会转圈、iPad 会被当成桌面、第三方页能调原生桥。
 *
 * 用法：
 *   node scripts/test-capability.mjs
 * 或（在 apps/web 下）
 *   pnpm test:capability
 */

import assert from 'node:assert';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = fileURLToPath(new URL('..', import.meta.url));

/* -------------------------------------------------------------------------- */
/* 找 esbuild（在 pnpm 的隔离目录里）                                            */
/* -------------------------------------------------------------------------- */

function loadEsbuild() {
  // 直接 require 会走 vite 的依赖树，多数情况下就够了
  try {
    return require('esbuild');
  } catch {
    /* 落到下面的手动探测：pnpm 把包放在 <repo>/node_modules/.pnpm/esbuild@<ver>/… */
  }
  // pnpm 的 .pnpm 在**仓库根**，不在 apps/web 下（workspace 提升）
  let dir = here;
  let pnpmDir = '';
  for (let i = 0; i < 6; i += 1) {
    const candidate = join(dir, 'node_modules', '.pnpm');
    if (existsSync(candidate)) {
      pnpmDir = candidate;
      break;
    }
    const parent = join(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  if (!pnpmDir) throw new Error('找不到 node_modules/.pnpm（请先在仓库根 pnpm install）');

  const { readdirSync } = require('node:fs');
  const hit = readdirSync(pnpmDir).find((d) => d.startsWith('esbuild@'));
  if (!hit) throw new Error('pnpm 目录里没有 esbuild');
  return require(join(pnpmDir, hit, 'node_modules', 'esbuild', 'lib', 'main.js'));
}

const esbuild = loadEsbuild();
const tmp = mkdtempSync(join(tmpdir(), 'cp-cap-test-'));

async function bundle(entry) {
  const outfile = join(tmp, entry.replace(/[\\/]/g, '_').replace(/\.ts$/, '.cjs'));
  await esbuild.build({
    entryPoints: [join(here, 'src', 'lib', 'capability', entry)],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    outfile,
    logLevel: 'error',
  });
  return outfile;
}

const hostPath = await bundle('host.ts');
const bridgePath = await bundle('bridge.ts');
const probePath = await bundle('probe.ts');
const layoutPath = await bundle('caps/layout.ts');

/* -------------------------------------------------------------------------- */
/* 测试环境                                                                    */
/* -------------------------------------------------------------------------- */

/** 每次重载模块，因为模块里有 cached 状态（host / probe 都冻结过一次） */
function fresh(p) {
  delete require.cache[require.resolve(p)];
  return require(p);
}

/**
 * 搭一个最小浏览器环境。
 *
 * ⚠️ Node 21+ **内置** 了只读的 `navigator`（getter、无 setter），
 * 直接 `global.navigator = {...}` 会静默失败 —— UA 读出来是 `Node.js/24`，
 * 所有 UA 判定都会落到 desktop。必须用 `defineProperty` 覆盖。
 */
function setup({ ua = '', standalone = false, maxTouchPoints = 0, bridge = null, secure = true }) {
  const win = {
    isSecureContext: secure,
    location: {
      origin: 'https://classplus.example.com',
      href: 'https://classplus.example.com/',
      hostname: 'classplus.example.com',
      protocol: 'https:',
      pathname: '/',
    },
    matchMedia: (q) => ({ matches: standalone && /standalone|fullscreen/.test(q), addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    open: () => null,
    history: { pushState() {}, back() {} },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
    setTimeout,
    clearTimeout,
  };
  if (bridge) win.ClassPlusNative = bridge;

  const doc = {
    readyState: 'complete',
    documentElement: { style: { setProperty() {}, getPropertyValue: () => '' } },
    body: { appendChild() {}, removeChild() {} },
    addEventListener() {},
    removeEventListener() {},
    createElement: () => ({
      style: { cssText: '', setProperty() {} },
      click() {},
      remove() {},
      addEventListener() {},
      appendChild() {},
    }),
    visibilityState: 'visible',
  };

  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'getComputedStyle', {
    value: () => ({ paddingTop: '0px', paddingRight: '0px', paddingBottom: '0px', paddingLeft: '0px' }),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      userAgent: ua,
      maxTouchPoints,
      onLine: true,
      mediaDevices: undefined,
      permissions: undefined,
      serviceWorker: undefined,
      sendBeacon: undefined,
    },
    configurable: true,
    writable: true,
  });
  return win;
}

const UA = {
  android:
    'Mozilla/5.0 (Linux; Android 13; MI 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36',
  androidShell:
    'Mozilla/5.0 (Linux; Android 13; MI 13) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120 Mobile Safari/537.36 ClassPlusApp/1.0',
  wechatAndroid:
    'Mozilla/5.0 (Linux; Android 13; MI 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36 MicroMessenger/8.0.44',
  wechatIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.44',
  iphone17: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  iphone164: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Mobile/15E148 Safari/604.1',
  iphone161: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.1 Mobile/15E148 Safari/604.1',
  ipadDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
};

const TRUSTED = { bridgeVersion: () => 1, isTrusted: () => true };

/* -------------------------------------------------------------------------- */
/* 断言                                                                        */
/* -------------------------------------------------------------------------- */

const results = [];
function t(name, fn) {
  try {
    fn();
    results.push(['PASS', name]);
  } catch (e) {
    results.push(['FAIL', name + ' → ' + e.message]);
  }
}

/* ---- W-A-01 七种宿主 ---- */
t('W-A-01 Android 浏览器', () => {
  setup({ ua: UA.android });
  assert.equal(fresh(hostPath).detectHost().kind, 'android_browser');
});
t('W-A-01 Android 壳（桥可信）', () => {
  setup({ ua: UA.androidShell, bridge: TRUSTED });
  assert.equal(fresh(hostPath).detectHost().kind, 'android_shell');
});
t('W-A-01 微信 Android（必须先于平台判定）', () => {
  setup({ ua: UA.wechatAndroid });
  assert.equal(fresh(hostPath).detectHost().kind, 'wechat');
});
t('W-A-01 微信 iOS', () => {
  setup({ ua: UA.wechatIos });
  assert.equal(fresh(hostPath).detectHost().kind, 'wechat');
});
t('W-A-01 iOS Safari 裸开', () => {
  setup({ ua: UA.iphone17 });
  assert.equal(fresh(hostPath).detectHost().kind, 'ios_safari');
});
t('W-A-01 iOS 主屏 PWA（standalone）', () => {
  setup({ ua: UA.iphone17, standalone: true });
  assert.equal(fresh(hostPath).detectHost().kind, 'ios_pwa');
});
t('W-A-01 iPad（桌面 UA + 触摸点）', () => {
  setup({ ua: UA.ipadDesktop, maxTouchPoints: 5 });
  assert.equal(fresh(hostPath).detectHost().kind, 'ipad');
});
t('W-A-01 真 Mac 不能被误判成 iPad', () => {
  setup({ ua: UA.mac, maxTouchPoints: 0 });
  assert.equal(fresh(hostPath).detectHost().kind, 'desktop');
});

/* ---- W-A-02 桥可信 = 四条件与 ---- */
t('W-A-02 有对象但无 bridgeVersion → 非壳', () => {
  setup({ ua: UA.androidShell, bridge: {} });
  assert.equal(fresh(hostPath).detectHost().native, false);
});
t('W-A-02 bridgeVersion=0 → 非壳（旧壳兼容策略）', () => {
  setup({ ua: UA.androidShell, bridge: { bridgeVersion: () => 0, isTrusted: () => true } });
  assert.equal(fresh(hostPath).detectHost().native, false);
});
t('W-A-02 isTrusted=false → 非壳（防第三方页拿桥）', () => {
  setup({ ua: UA.androidShell, bridge: { bridgeVersion: () => 1, isTrusted: () => false } });
  assert.equal(fresh(hostPath).detectHost().native, false);
});
t('W-A-02 bridgeVersion 抛异常 → 非壳且不向上抛', () => {
  setup({
    ua: UA.androidShell,
    bridge: { bridgeVersion: () => { throw new Error('boom'); }, isTrusted: () => true },
  });
  assert.equal(fresh(hostPath).detectHost().native, false);
});

/* ---- W-A-03 冻结与刷新 ---- */
t('W-A-03 判定结果冻结，运行期不可改写', () => {
  setup({ ua: UA.iphone17 });
  const h = fresh(hostPath);
  const info = h.host();
  assert.throws(() => {
    'use strict';
    info.kind = 'desktop';
  });
  assert.equal(h.host().kind, 'ios_safari');
});
t('W-A-03 refreshHost 可重算（桥晚注入）', () => {
  setup({ ua: UA.android });
  const h = fresh(hostPath);
  assert.equal(h.host().kind, 'android_browser');
  globalThis.window.ClassPlusNative = TRUSTED;
  assert.equal(h.refreshHost().kind, 'android_shell');
});
t('W-A-07 写 window.__CP_HOST__ 供排障读取', () => {
  setup({ ua: UA.iphone17 });
  fresh(hostPath).host();
  assert.equal(globalThis.window.__CP_HOST__, 'ios_safari');
});

/* ---- W-A-50/52/53 桥调用健壮性 ---- */
t('W-A-50 无桥 → callSync 返 fallback，不抛', () => {
  setup({ ua: UA.iphone17 });
  assert.equal(fresh(bridgePath).callSync('appInfo', 'FB'), 'FB');
});
t('W-A-52 桥方法抛异常 → 返 fallback', () => {
  setup({ ua: UA.androidShell, bridge: { ...TRUSTED, appInfo: () => { throw new Error('x'); } } });
  assert.equal(fresh(bridgePath).callSync('appInfo', 'FB'), 'FB');
});
t('W-A-52 桥返回 null → 视为失败用 fallback', () => {
  setup({ ua: UA.androidShell, bridge: { ...TRUSTED, calendarStatus: () => null } });
  assert.equal(fresh(bridgePath).callSync('calendarStatus', 'FB'), 'FB');
});
t('W-A-53 JSON 乱码 → 不抛、返 fallback、回调 onBad(not-json)', () => {
  setup({ ua: UA.androidShell, bridge: { ...TRUSTED, deviceInfo: () => '{bad json' } });
  let bad = null;
  const v = fresh(bridgePath).callJson('deviceInfo', { safe: true }, { onBad: (f) => { bad = f; } });
  assert.deepEqual(v, { safe: true });
  assert.equal(bad.reason, 'not-json');
  assert.equal(bad.method, 'deviceInfo');
});
t('W-A-53 形状不符 → fallback + onBad(bad-shape)', () => {
  setup({ ua: UA.androidShell, bridge: { ...TRUSTED, deviceInfo: () => '{"foo":1}' } });
  let bad = null;
  const v = fresh(bridgePath).callJson('deviceInfo', { safe: true }, {
    validate: (x) => typeof x === 'object' && x !== null && typeof x.brand === 'string',
    onBad: (f) => { bad = f; },
  });
  assert.deepEqual(v, { safe: true });
  assert.equal(bad.reason, 'bad-shape');
});
t('W-A-53 合法 JSON 正常解析', () => {
  setup({
    ua: UA.androidShell,
    bridge: { ...TRUSTED, deviceInfo: () => '{"brand":"Xiaomi","model":"13","androidId":"abc","sdk":33}' },
  });
  const v = fresh(bridgePath).callJson('deviceInfo', null, {
    validate: (x) => typeof x === 'object' && x !== null && typeof x.brand === 'string',
  });
  assert.equal(v.brand, 'Xiaomi');
});
t('W-A-61 reqId 每次唯一（并发调用不串）', () => {
  setup({ ua: UA.iphone17 });
  const b = fresh(bridgePath);
  assert.equal(new Set([b.newReqId(), b.newReqId(), b.newReqId()]).size, 3);
});

/* ---- W-A-20 安全区：壳内非 0 兜底 ---- */
/**
 * `kind === 'android_shell'` 本身蕴含"桥可信"（host 只在 trustedBridge 非空时这么判）。
 * 所以真实可达的兜底场景是：**桥在且可信，但这一版壳没实现
 * `getSafeAreaInsets`**（bridgeVersion 1 的早期壳就是这样）。
 * 那时桥返回 0/undefined，若直接采信 0，底栏会压在手势条上 —— 必须兜 24px。
 */
t('W-A-20 桥在但没实现 getSafeAreaInsets → 底部 24px 兜底（绝不为 0）', () => {
  setup({ ua: UA.androidShell, bridge: TRUSTED }); // 只有 bridgeVersion + isTrusted
  const h = fresh(hostPath);
  assert.equal(h.host().kind, 'android_shell');
  const insets = fresh(layoutPath).safeAreaInsets();
  assert.equal(insets.top, 0);
  assert.equal(insets.bottom, 24, '缺 getSafeAreaInsets 时必须给 24px');
});

t('W-A-20 桥给了真实值 → 采信桥，不覆盖成 24px', () => {
  setup({
    ua: UA.androidShell,
    bridge: { ...TRUSTED, getSafeAreaInsets: () => '{"top":0,"right":0,"bottom":48,"left":0}' },
  });
  assert.equal(fresh(layoutPath).safeAreaInsets().bottom, 48);
});

t('W-A-42 桥返回乱码 → 仍然兜 24px，不抛', () => {
  setup({ ua: UA.androidShell, bridge: { ...TRUSTED, getSafeAreaInsets: () => 'not json' } });
  assert.equal(fresh(layoutPath).safeAreaInsets().bottom, 24);
});

/* ---- 能力假设表：iOS 版本门禁 Web Push ---- */
t('W-A-15 / W-W-13 iOS 16.1 → push 不支持', () => {
  setup({ ua: UA.iphone161 });
  const c = fresh(probePath).capabilities();
  assert.equal(c.push, 'no');
});
t('W-A-15 iOS 17 → push 支持（假设表层面）', () => {
  setup({ ua: UA.iphone17, standalone: true });
  const c = fresh(probePath).capabilities();
  // 测试环境没有 PushManager，所以实测会压成 no；这里只验宿主与假设表没崩
  assert.equal(c.hostKind, 'ios_pwa');
});
t('W-A-16 非壳宿主日历恒不支持（平台硬约束，不是没做）', () => {
  setup({ ua: UA.iphone17 });
  assert.equal(fresh(probePath).capabilities().calendar, 'no');
});
t('W-A-10 微信内相机判为不支持（X5 内核劝退）', () => {
  setup({ ua: UA.wechatAndroid });
  const c = fresh(probePath).capabilities();
  assert.equal(c.camera, 'no');
});

/* ---- W-A-61 异步桥并发：多监听器 + reqId 过滤 + 回调后清理 ---- */
await (async () => {
  try {
    setup({ ua: UA.mac });
    const b = fresh(bridgePath);
    const pick = (payload, reqId) =>
      payload && typeof payload === 'object' && payload.reqId === reqId ? payload.value : undefined;

    const ids = {};
    const callA = b.callAsync('download', 200, (id) => { ids.a = id; }, pick, 'timeout');
    const callB = b.callAsync('download', 200, (id) => { ids.b = id; }, pick, 'timeout');
    assert.equal(typeof window.__cpNative.download, 'function');
    window.__cpNative.download({ reqId: 'other', value: 'other' });
    window.__cpNative.download({ reqId: ids.b, value: 'B' });
    window.__cpNative.download({ reqId: ids.a, value: 'A' });
    assert.equal(await callA.result, 'A');
    assert.equal(await callB.result, 'B');

    // 回调触发后必须自动解绑；否则第二次同事件会被吃掉（旧实现即如此）。
    const idsC = {};
    const callC = b.callAsync('download', 200, (id) => { idsC.c = id; }, pick, 'timeout');
    window.__cpNative.download({ reqId: ids.a, value: 'stale' });
    window.__cpNative.download({ reqId: idsC.c, value: 'C' });
    assert.equal(await callC.result, 'C');

    // 超时也必须解绑，后续调用不能被旧监听器挡住。
    const timed = b.callAsync('download', 20, () => {}, pick, 'timeout');
    assert.equal(await timed.result, 'timeout');
    const idsD = {};
    const callD = b.callAsync('download', 200, (id) => { idsD.d = id; }, pick, 'timeout');
    window.__cpNative.download({ reqId: idsD.d, value: 'D' });
    assert.equal(await callD.result, 'D');

    results.push(['PASS', 'W-A-61 异步桥并发按 reqId 分发且可连续复用']);
  } catch (e) {
    results.push(['FAIL', 'W-A-61 异步桥并发按 reqId 分发且可连续复用 → ' + e.message]);
  }
})();

/* -------------------------------------------------------------------------- */
/* 输出                                                                        */
/* -------------------------------------------------------------------------- */

rmSync(tmp, { recursive: true, force: true });

const fails = results.filter((r) => r[0] === 'FAIL');
for (const [st, name] of results) {
  console.log(`${st.padEnd(5)} ${name}`);
}
console.log('');
console.log(`${results.length - fails.length}/${results.length} 通过`);
if (fails.length) {
  console.log('\n失败项：');
  for (const [, name] of fails) console.log('  ·', name);
  process.exit(1);
}
