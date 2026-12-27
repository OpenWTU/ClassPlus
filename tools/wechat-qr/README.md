# WeChatQRCode Web WASM（自编译产物）

日常 **Web 发布无需安装 Emscripten/CMake** —— 运行时产物已经提交：

- `apps/web/src/features/wechat-qr/vendor/wq-runtime.js`
- `apps/web/src/features/wechat-qr/vendor/wq.wasm`
- `apps/web/src/features/wechat-qr/vendor/{detect.onnx,sr.onnx,LICENSE}`
- `apps/web/src/features/wechat-qr/wechatQr.worker.ts`（适配 `qr-camera-scanner` worker 协议）

## 版本与来源

| 部件 | 版本/来源 |
|---|---|
| OpenCV | 5.1.0 tag，commit `e4f78fbcf1a773fbed69e14500e8b734963eb585` |
| wechat_qrcode 模块 | opencv_contrib 5.x commit `eca97a4adb2fa32afc82478947d7f049fce57ee1`（ONNX detect/sr，经裁剪 CMake，Apache-2.0） |
| C API 包装 | `src/wq_wasm.cpp`，改写自 PPKunOfficial/wechat-qrcode-wasm（Apache-2.0；保留上游 NOTICE） |
| DNN 层裁剪 | `trim_dnn_registry.py`，只保留模型用到的 14 种层（约 7.8MB → 4.4MB） |
| Emscripten | 7.0.5，单线程、无 SIMD、无 pthread，不需要 COOP/COEP |
| 模型 | `models/detect.onnx`、`models/sr.onnx`（WeChat QR 原始模型；许可见 `models/LICENSE`） |

当前产物大小与 SHA-256 见 `manifest.json`（构建脚本会同步更新）。

## 可复现构建

```bash
# 主机：自动安装 emsdk 7.0.5，clone OpenCV 5.1.0，编译并链接
SYNC_VENDOR=1 bash tools/wechat-qr/build-web.sh

# 或 Docker（容器内编译，产物输出到 tools/wechat-qr/dist）
docker build -f tools/wechat-qr/Dockerfile -t classplus-wechat-qr .
docker run --rm -v "$PWD/tools/wechat-qr/dist:/out" classplus-wechat-qr
```

说明：本仓库的已提交产物在本机以 Emscripten 7.0.5 + OpenCV 5.1.0 构建并通过 Node/README
示例验证；当前环境没有 Docker，Dockerfile 未实际运行验证（步骤与主机脚本一致）。

构建脚本把 OpenCV 与模块源码放到 `~/.cache/classplus-wechat-qr/`，不会污染仓库；
仅 `SYNC_VENDOR=1` 时覆盖提交产物和 manifest。

## 许可与归属

- `LICENSE`：Apache-2.0（来自参考实现 PPKunOfficial/wechat-qrcode-wasm）
- `NOTICE` / `THIRD_PARTY_NOTICES.md`：上游版权与第三方说明
- `models/LICENSE`：WeChat QR 模型许可
- OpenCV 本体及各依赖遵循各自许可；构建产物中保留 OpenCV 版权声明。

## 验证

```bash
# Web 类型检查/测试/构建
pnpm --filter @classplus/web lint
pnpm --filter @classplus/web test:capability
pnpm --filter @classplus/web build
```

运行时按需加载：首次打开 CameraScanner 才加载 worker/WASM/模型；
浏览器 HTTP 缓存 + 站点 Service Worker cache-first 复用；WASM 初始化失败时
自动切换到 qr-camera-scanner 的 zxing-wasm worker（不使用 BarcodeDetector）。
