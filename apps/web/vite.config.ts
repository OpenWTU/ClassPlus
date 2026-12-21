import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

/**
 * ClassPlus Web · Vite 配置
 *
 * - `@` → src
 * - 开发期 `/api` 代理到本地 API（http://127.0.0.1:3100）
 * - 生产期前端只请求相对路径 `/api`，由 Nginx 反代到 API
 * - `build.target` 锁到 **Chrome 111 / Safari 16.4**（见下方注释）
 */

/**
 * 内核下限为什么是 Chrome 111 / Safari 16.4 —— 这是**实测倒推**，不是拍脑袋。
 *
 * 产物 CSS 里有：
 *   · `color-mix()` 169 处 —— Chrome 111 才支持
 *   · `@property` 62 处     —— Safari 16.4 才支持
 *   · `oklch()` 9 处        —— Chrome 111 / Safari 15.4
 *
 * 这是 Tailwind v4 的产物特性，不可能靠 JS 转译绕开（CSS 不经过 esbuild 降级）。
 * 要往下压到 Chrome 87 就得手写 CSS 回退，代价约 +2 人日，换的是 2020 年前机型
 * —— 这个班的学生不会用那种设备，所以选择不压，改为**给不达标的设备一个明确的
 * 门禁页**（见 index.html 里的 gate），而不是白屏。
 *
 * 锁 `target` 的另一个作用：esbuild 不会把 `?.`、`??` 之类降级成 ES2015，
 * 产物能小 5~8%。
 */
const BROWSER_TARGET = ['chrome111', 'safari16.4', 'firefox115', 'edge111'];

/**
 * 构建号：用入口文件 + 依赖树的哈希。
 *
 * 用途有三处，必须是**同一个值**：
 *   1. `window.__CP_BUILD__`（index.html 内联）—— 页面用它跟 `/version.json` 比对
 *   2. `sw.js` 的 `CACHE_NAME` —— 换构建号就换缓存，旧缓存在 activate 时清理
 *   3. `/version.json` 的 `build` 字段 —— 部署后新构建的"身份证"
 *
 * 不用时间戳：重新构建但产物完全一样时不该提示"有新版本"
 * （干跑一次部署就全员弹提示很烦）。
 *
 * ## 为什么必须从产物算，不能从源码算
 *
 * 第一版是从 `index.html + package.json + vite.config.ts` 算的 —— **错的**。
 * 那三个文件只改业务代码时不变化，于是：
 *   只改了业务代码 → chunk 换了 hash → 部署上线
 *   → build id 没变 → 旧页面拉 /version.json 发现"一样"
 *   → 「有新版本」提示永远不出现 → 用户点路由时 chunk 已删 → 白屏
 *
 * 从产物算就没这个问题：chunk 变了，hash 就变了。
 */
function buildIdFromDist(outDir: string): string {
  const h = createHash('sha256');
  try {
    for (const f of readdirSync(`${outDir}/assets`).sort()) h.update(f);
  } catch {
    // 没有 assets 目录 → 退化成时间戳，至少能区分两次构建
    h.update(String(Date.now()));
  }
  return h.digest('hex').slice(0, 10);
}

/**
 * 把构建号注入三个地方，并产出 `version.json`。
 *
 * 为什么用插件而不是在 `main.tsx` 里 `import.meta.env`：
 * `sw.js` 是 `public/` 下的静态文件，Vite 不会处理它，
 * 只能等打包完之后直接在 `dist/` 里替换占位符。
 */
function injectBuildId(): Plugin {
  let root = '';

  return {
    name: 'classplus:inject-build-id',
    apply: 'build',
    configResolved(cfg) {
      root = cfg.root;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        /**
         * 这里只能写占位符 —— 真正的构建号要等产物出来才算得出来
         * （它由 assets 的文件名哈希决定）。`closeBundle` 会替换掉它。
         */
        return html.replace(
          '<!--__CP_BUILD__-->',
          '<script>window.__CP_BUILD__="__CP_BUILD_ID__";</script>',
        );
      },
    },
    closeBundle() {
      const outDir = `${root}/dist`;
      const buildId = buildIdFromDist(outDir);

      // index.html：把占位符换成真正的构建号
      try {
        const htmlPath = `${outDir}/index.html`;
        writeFileSync(htmlPath, readFileSync(htmlPath, 'utf8').replaceAll('__CP_BUILD_ID__', buildId));
      } catch {
        /* index.html 不存在就见鬼了，忽略 */
      }

      // sw.js：替换缓存名占位符（否则缓存名永远是 __CP_BUILD_ID__，旧缓存清不掉）
      try {
        const swPath = `${outDir}/sw.js`;
        writeFileSync(swPath, readFileSync(swPath, 'utf8').replaceAll('__CP_BUILD_ID__', buildId));
      } catch {
        /* 没有 sw.js 就算了 */
      }

      // version.json：给"部署窗口治理"用（W-O-03）
      writeFileSync(
        `${outDir}/version.json`,
        JSON.stringify({ build: buildId, at: new Date().toISOString() }, null, 0),
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), injectBuildId()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      /*
        `@classplus/shared` 指向**源码**而不是 dist。

        原因：它的 dist 是 CommonJS（tsc 默认 module 目标），
        Rollup 对 CJS 做不了具名导出的静态分析，一旦 web 从它里面
        导入运行时值（这次是 `REALTIME_PROTOCOL_VERSION`）就会报
        "is not exported"。以前 web 只 `import type`，编译后被擦除，
        所以这个问题一直没暴露。

        指向源码后由 Vite 直接编译 TS，mjs 输出天然带具名导出，
        也不需要为 shared 单独维护一份 ESM 构建产物。
      */
      '@classplus/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3100',
        changeOrigin: true,
        ws: false,
      },
      // 实时通道与 API 不同路径，Vite 的 /api 代理覆盖不到它。
      '/ws': {
        target: 'http://127.0.0.1:3100',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  preview: {
    port: 4173,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    target: BROWSER_TARGET,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
            return 'react-vendor';
          }
          if (id.includes('/@tanstack/')) {
            return 'tanstack-vendor';
          }
          if (id.includes('/recharts/') || id.includes('/d3-')) {
            return 'charts-vendor';
          }
          if (id.includes('/lucide-react/')) {
            return 'lucide-vendor';
          }
          if (id.includes('/qrcode') || id.includes('/html5-qrcode') || id.includes('/jsqr')) {
            return 'qr-vendor';
          }
        },
      },
    },
  },
});
