#!/usr/bin/env node
/**
 * Web 签到纯函数回归测试（自建最小断言，不引入测试框架）。
 * 与 test-capability 相同：用仓库已有的 esbuild 把 TS 打成 CJS 再跑。
 *
 * 覆盖：窗口公式（短活动/长活动、开/关签退）、签退开放时刻、凭证闸门。
 * 这些函数与服务端 checkin.phase.ts / checkin.service.ts 同源，改任意一侧需同步。
 */
import assert from 'node:assert';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = fileURLToPath(new URL('..', import.meta.url));

function loadEsbuild() {
  try {
    return require('esbuild');
  } catch {
    /* 按 pnpm 布局探测 */
  }
  let dir = here;
  let pnpmDir = '';
  for (let i = 0; i < 6; i += 1) {
    const candidate = join(dir, 'node_modules', '.pnpm');
    if (existsSync(candidate)) {
      pnpmDir = candidate;
      break;
    }
    const parent = dirname(dir);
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
const tmp = mkdtempSync(join(tmpdir(), 'cp-checkin-test-'));
const outfile = join(tmp, 'checkin.cjs');
await esbuild.build({
  stdin: {
    contents: `
      export { windowsOf, checkoutOpenAt, credentialBlock, selfCheckinBlock, describeCheckinError } from './src/features/checkin/selfCheckin';
      export { derivePhase } from './src/features/checkin/meta';
      export { parseScanParams, parseScanFromReturnPath, sanitizeReturnPath, isScanTicketToken } from './src/features/checkin/scanLandingPure';
      export { SCAN_MODES, scanRegion, quadrantTilesCover } from './src/features/checkin/scanGeometry';
    `,
    resolveDir: here,
    loader: 'ts',
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  outfile,
  logLevel: 'error',
});
const mod = require(outfile);
let passed = 0;
const t = (name, fn) => {
  fn();
  passed += 1;
  console.log('  ✓ ' + name);
};

const at = (hhmm) => `2026-12-14T${hhmm}:00+08:00`;
const activity = (start, end, policy = {}) => ({
  id: '1', sno: '', startAt: at(start), endAt: at(end),
  policy: { windowMin: 15, allowCheckout: false, ...policy },
});

t('常规活动（2h）签到至 end-W、签退开放同刻', () => {
  const a = activity('10:00', '12:00', { allowCheckout: true });
  const w = mod.windowsOf(a);
  assert.equal(w.openFrom.toISOString(), new Date(at('09:45')).toISOString());
  assert.equal(w.checkinUntil.toISOString(), new Date(at('11:45')).toISOString());
  assert.equal(mod.checkoutOpenAt(a).toISOString(), new Date(at('11:45')).toISOString());
});

t('短活动（20min）签到截止取 checkinEnd 而非 lateUntil', () => {
  const a = activity('10:00', '10:20', { allowCheckout: true });
  const w = mod.windowsOf(a);
  // lateUntil = 10:05，checkinEnd = 10:15，checkinDeadline = max = 10:15
  assert.equal(w.lateUntil.toISOString(), new Date(at('10:05')).toISOString());
  assert.equal(w.checkinUntil.toISOString(), new Date(at('10:15')).toISOString());
  assert.equal(mod.checkoutOpenAt(a).toISOString(), new Date(at('10:15')).toISOString());
});

t('不开签退时签到截止为 checkoutEnd，签退不可用', () => {
  const a = activity('10:00', '10:20', { allowCheckout: false });
  assert.equal(mod.windowsOf(a).checkinUntil.toISOString(), new Date(at('10:35')).toISOString());
  assert.equal(mod.checkoutOpenAt(a), null);
});

t('非法 windowMin / 缺失字段回退默认 15 分钟', () => {
  const a = activity('10:00', '12:00');
  a.policy = { windowMin: Number.NaN, allowCheckout: false };
  assert.equal(mod.windowsOf(a).windowMin, 15);
  a.policy = { windowMin: -5, allowCheckout: false };
  assert.equal(mod.windowsOf(a).windowMin, 15);
});

t('凭证闸门：qr/location 放行，纯 manual/无自助方式阻止，历史 passcode 视为阻塞', () => {
  assert.equal(mod.credentialBlock(['qr']), null);
  assert.equal(mod.credentialBlock(['location', 'qr']), null);
  assert.equal(mod.credentialBlock(['manual']).kind, 'manual');
  assert.equal(mod.credentialBlock([]).kind, 'manual');
  assert.notEqual(mod.credentialBlock(['passcode']), null);
});

t('derivePhase 与服务端相位一致（短活动）', () => {
  const a = activity('10:00', '10:20', { allowCheckout: true });
  const p = (s) => mod.derivePhase(a, new Date(at(s)).getTime());
  assert.equal(p('09:44'), 'before');
  assert.equal(p('10:14'), 'checkin');
  assert.equal(p('10:16'), 'checkout');
  assert.equal(p('10:36'), 'ended');
});

t('derivePhase 不开签退时 end-W 之后仍为 late 直到 checkoutEnd', () => {
  const a = activity('10:00', '12:00', { allowCheckout: false });
  const p = (s) => mod.derivePhase(a, new Date(at(s)).getTime());
  assert.equal(p('11:50'), 'late');
  assert.equal(p('12:10'), 'late');
  assert.equal(p('12:16'), 'ended');
});

t('扫码落地参数解析：合法 a/t 可读，缺活动/坏 token 丢弃', () => {
  assert.deepEqual(mod.parseScanParams('?a=245&t=AbCd1234_-xY'), { activityId: '245', token: 'AbCd1234_-xY' });
  assert.equal(mod.parseScanParams('?t=AbCd1234'), null);
  assert.equal(mod.parseScanParams('?a=245&t=bad token'), null);
  assert.equal(mod.parseScanParams('?a=../1&t=AbCd1234'), null);
});

t('登录回跳只允许站内路径，扫码回跳能解析出落地参数', () => {
  assert.equal(mod.sanitizeReturnPath('/checkin?a=245&t=AbCd1234'), '/checkin?a=245&t=AbCd1234');
  assert.equal(mod.sanitizeReturnPath('//evil.example/x'), null);
  assert.equal(mod.sanitizeReturnPath('https://evil.example/x'), null);
  assert.equal(mod.sanitizeReturnPath('/\\evil'), null);
  assert.equal(mod.sanitizeReturnPath('/login?redirect=/x'), null);
  assert.deepEqual(mod.parseScanFromReturnPath('/checkin?a=245&t=AbCd1234'), {
    activityId: '245',
    token: 'AbCd1234',
  });
  assert.equal(mod.parseScanFromReturnPath('/checkin?t=AbCd1234'), null);
  assert.equal(mod.parseScanFromReturnPath('/score?a=245&t=AbCd1234'), null);
  assert.equal(mod.isScanTicketToken('st1_AbCd1234'), true);
  assert.equal(mod.isScanTicketToken('AbCd1234'), false);
});

t('扫码多尺度区域：不要求居中，2×2 重叠分块覆盖整幅画面（任意角落/位置）', () => {
  for (const [w, h] of [[1280, 720], [1920, 1080], [640, 480], [720, 1280]]) {
    assert.equal(mod.quadrantTilesCover(w, h), true, `${w}x${h} 四块必须全屏覆盖`);
    for (const mode of mod.SCAN_MODES) {
      const r = mod.scanRegion(mode, w, h);
      assert.ok(r.sx >= 0 && r.sy >= 0 && r.sx + r.sw <= w && r.sy + r.sh <= h, `${mode} 越界`);
      assert.ok(r.outW >= 2 && r.outH >= 2);
      if (mode === 'full') assert.ok(Math.max(r.outW, r.outH) <= 1920);
      else assert.ok(Math.max(r.outW, r.outH) <= 1400);
    }
    // 很小的二维码在四角/边缘时必须落入分块，且分块会被放大采样
    const corner = mod.scanRegion('tl', w, h);
    assert.ok(corner.outW >= corner.sw && corner.outH >= corner.sh);
  }
  const full = mod.scanRegion('full', 1920, 1080);
  assert.equal(full.outW, 1920);
  const small = mod.scanRegion('center', 1920, 1080);
  assert.equal(small.sw, 960);
  assert.ok(small.outW > small.sw, '中央 50% 必须放大后再解码');
});

rmSync(tmp, { recursive: true, force: true });
console.log(`checkin pure: ${passed}/${passed} 通过`);
