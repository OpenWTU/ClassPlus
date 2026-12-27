#!/usr/bin/env bash
# 可复现构建：OpenCV 5.1.0 + wechat_qrcode (ONNX) + zxing QR reader -> wq.wasm / wq.js
#
# 日常 Web 发布不需要跑它（产物已提交在 apps/web/src/features/wechat-qr/vendor）。
# 只有升级 OpenCV/wechat_qrcode 或重新审计供应链时才运行。
#
# 依赖：Linux、git、python3、cmake、ninja、Emscripten（脚本会自动装 emsdk）。
# 用法：
#   bash tools/wechat-qr/build-web.sh
#   SYNC_VENDOR=1 bash tools/wechat-qr/build-web.sh
set -euo pipefail

TOOLS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TOOLS_DIR/../.." && pwd)"
BUILD_ROOT="${WECHAT_QR_WORK_DIR:-${HOME}/.cache/classplus-wechat-qr}"
OPENCV_TAG="${OPENCV_TAG:-5.1.0}"
OPENCV_COMMIT="${OPENCV_COMMIT:-e4f78fbcf1a773fbed69e14500e8b734963eb585}"
EMSDK_VERSION="${EMSDK_VERSION:-7.0.5}"
OUT_DIR="${OUT_DIR:-${BUILD_ROOT}/dist}"
OPENCV_DIR="${BUILD_ROOT}/opencv"
EMSDK_DIR="${BUILD_ROOT}/emsdk"

export PATH="${HOME}/.local/bin:${PATH}"

if [ ! -d "${EMSDK_DIR}" ]; then
  git clone --depth 1 https://github.com/emscripten-core/emsdk.git "${EMSDK_DIR}"
fi
if [ ! -f "${EMSDK_DIR}/emsdk_env.sh" ] || ! "${EMSDK_DIR}/upstream/emscripten/emcc" --version 2>/dev/null | grep -q "${EMSDK_VERSION} "; then
  (cd "${EMSDK_DIR}" && ./emsdk install "${EMSDK_VERSION}" && ./emsdk activate "${EMSDK_VERSION}")
fi
# shellcheck disable=SC1091
source "${EMSDK_DIR}/emsdk_env.sh" >/dev/null 2>&1

if [ ! -d "${OPENCV_DIR}/.git" ]; then
  git clone --depth 1 --branch "${OPENCV_TAG}" https://github.com/opencv/opencv.git "${OPENCV_DIR}"
fi
ACTUAL_COMMIT="$(git -C "${OPENCV_DIR}" rev-parse HEAD)"
if [ "${ACTUAL_COMMIT}" != "${OPENCV_COMMIT}" ]; then
  echo "OpenCV commit mismatch: expected ${OPENCV_COMMIT}, got ${ACTUAL_COMMIT}" >&2
  exit 1
fi

# DNN 注册表裁剪（幂等）：只保留 WeChat 模型用到的 14 种层，约 7.8MB -> 4.4MB
python3 "${TOOLS_DIR}/trim_dnn_registry.py" --opencv "${OPENCV_DIR}"

BUILD_DIR="${BUILD_ROOT}/build-web"
INSTALL_DIR="${BUILD_ROOT}/install"
rm -rf "${BUILD_DIR}" "${INSTALL_DIR}"
mkdir -p "${BUILD_DIR}" "${OUT_DIR}/models"
FLAGS="-O2 -DOPENCV_HAVE_FILESYSTEM_SUPPORT=1"

emcmake cmake -G Ninja -S "${OPENCV_DIR}" -B "${BUILD_DIR}" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
  -DCMAKE_INSTALL_PREFIX="${INSTALL_DIR}" \
  -DCMAKE_CXX_STANDARD=17 -DCMAKE_CXX_STANDARD_REQUIRED=ON \
  -DOPENCV_EXTRA_MODULES_PATH="${TOOLS_DIR}/third_party/opencv_modules" \
  -DBUILD_LIST=core,imgproc,flann,geometry,dnn,wechat_qrcode \
  -DBUILD_SHARED_LIBS=OFF -DBUILD_opencv_world=OFF -DBUILD_opencv_apps=OFF -DBUILD_opencv_js=OFF \
  -DBUILD_opencv_python2=OFF -DBUILD_opencv_python3=OFF -DBUILD_JAVA=OFF -DBUILD_OBJC=OFF \
  -DBUILD_TESTS=OFF -DBUILD_PERF_TESTS=OFF -DBUILD_EXAMPLES=OFF -DBUILD_DOCS=OFF -DBUILD_PACKAGE=OFF \
  -DBUILD_PROTOBUF=ON -DPROTOBUF_UPDATE_FILES=OFF -DWITH_PROTOBUF=ON -DBUILD_ZLIB=ON -DWITH_ZLIB=ON \
  -DWITH_1394=OFF -DWITH_ADE=OFF -DWITH_VTK=OFF -DWITH_EIGEN=OFF -DWITH_FFMPEG=OFF -DWITH_GSTREAMER=OFF \
  -DWITH_GTK=OFF -DWITH_GTK_2_X=OFF -DWITH_IPP=OFF -DWITH_AVIF=OFF -DWITH_JASPER=OFF -DWITH_JPEG=OFF \
  -DWITH_WEBP=OFF -DWITH_OPENEXR=OFF -DWITH_OPENJPEG=OFF -DWITH_PNG=OFF -DWITH_TIFF=OFF -DWITH_OPENCL=OFF \
  -DWITH_OPENCL_SVM=OFF -DWITH_OPENCLAMDFFT=OFF -DWITH_OPENCLAMDBLAS=OFF -DWITH_OPENGL=OFF -DWITH_OPENNI=OFF \
  -DWITH_OPENNI2=OFF -DWITH_V4L=OFF -DWITH_GPHOTO2=OFF -DWITH_LAPACK=OFF -DWITH_ITT=OFF -DWITH_TBB=OFF \
  -DWITH_OPENMP=OFF -DWITH_PTHREADS_PF=OFF -DWITH_MSMF=OFF -DWITH_DSHOW=OFF -DWITH_QUIRC=OFF -DWITH_OPENVX=OFF \
  -DWITH_VA=OFF -DWITH_VA_INTEL=OFF -DWITH_DIRECTX=OFF -DWITH_WIN32UI=OFF -DWITH_VULKAN=OFF \
  -DWITH_OPENCL_D3D11_NV=OFF -DWITH_ENGINE=OFF -DWITH_WEBNN=OFF -DWITH_CANN=OFF \
  -DOPENCV_WECHAT_QRCODE_URL= -DCV_ENABLE_INTRINSICS=OFF -DCPU_BASELINE= -DCPU_DISPATCH= \
  -DCMAKE_C_FLAGS="${FLAGS}" -DCMAKE_CXX_FLAGS="${FLAGS}"

# 6 核 14G 机器实测 5 并发可在数分钟内完成；内存小的环境可改成 --parallel 2
cmake --build "${BUILD_DIR}" --parallel "${WECHAT_QR_JOBS:-5}"
cmake --build "${BUILD_DIR}" --target install

LIB="${INSTALL_DIR}/lib"
TP="${LIB}/opencv5/3rdparty"
mkdir -p "${OUT_DIR}/models"
em++ "${TOOLS_DIR}/src/wq_wasm.cpp" \
  -I "${INSTALL_DIR}/include/opencv5" \
  -std=c++17 --no-entry -fexceptions -sDISABLE_EXCEPTION_CATCHING=0 \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createWeChatQRCodeModule \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sMAXIMUM_MEMORY=2147483648 \
  -sSTACK_SIZE=5242880 -sFORCE_FILESYSTEM=1 -sENVIRONMENT=web,worker,node \
  -sEXPORTED_FUNCTIONS=_malloc,_free,_wq_init,_wq_scan,_wq_result_json,_wq_last_error,_wq_reset,_wq_opencv_version \
  -sEXPORTED_RUNTIME_METHODS=FS,UTF8ToString,stringToUTF8,lengthBytesUTF8,getValue,HEAPU8 \
  -sASSERTIONS=0 -O3 \
  -Wl,--start-group \
  "${LIB}/libopencv_wechat_qrcode.a" "${LIB}/libopencv_dnn.a" "${LIB}/libopencv_geometry.a" \
  "${LIB}/libopencv_imgproc.a" "${LIB}/libopencv_flann.a" "${LIB}/libopencv_core.a" \
  "${TP}/liblibprotobuf.a" "${TP}/libzlib.a" "${TP}/liblibharfbuzz.a" \
  -Wl,--end-group \
  -o "${OUT_DIR}/wq.js"

cp "${TOOLS_DIR}/models/detect.onnx" "${TOOLS_DIR}/models/sr.onnx" "${TOOLS_DIR}/models/LICENSE" "${OUT_DIR}/models/"

python3 - "${OUT_DIR}" "${OPENCV_TAG}" "${OPENCV_COMMIT}" <<'PY'
import hashlib, json, sys, pathlib
out = pathlib.Path(sys.argv[1])
files = {}
for rel in ['wq.js', 'wq.wasm', 'models/detect.onnx', 'models/sr.onnx', 'models/LICENSE']:
    p = out / rel
    files[rel] = {'bytes': p.stat().st_size, 'sha256': hashlib.sha256(p.read_bytes()).hexdigest()}
manifest = {
    'name': 'classplus-wechat-qrcode-wasm',
    'opencv': {'tag': sys.argv[2], 'commit': sys.argv[3]},
    'wechat_qrcode': 'opencv_contrib 5.x commit eca97a4adb2fa32afc82478947d7f049fce57ee1 (ONNX detect+sr, vendored under Apache-2.0)',
    'tools': {'emsdk': '7.0.5', 'wrapper': 'wq_wasm.cpp (adapted from PPKunOfficial/wechat-qrcode-wasm, Apache-2.0)'},
    'files': files,
}
(out / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
PY

if [ "${SYNC_VENDOR:-0}" = "1" ]; then
  VENDOR="${REPO_ROOT}/apps/web/src/features/wechat-qr/vendor"
  cp "${OUT_DIR}/wq.js" "${VENDOR}/wq-runtime.js"
  cp "${OUT_DIR}/wq.wasm" "${VENDOR}/wq.wasm"
  cp "${OUT_DIR}/models/detect.onnx" "${OUT_DIR}/models/sr.onnx" "${OUT_DIR}/models/LICENSE" "${VENDOR}/"
  cp "${OUT_DIR}/manifest.json" "${TOOLS_DIR}/manifest.json"
fi
echo "built: ${OUT_DIR}"
