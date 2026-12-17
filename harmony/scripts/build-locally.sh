#!/usr/bin/env bash
# 在本机（Linux）用官方 Command Line Tools 构建 HAP
#
# 前提：
#   1. 已下载 Command Line Tools for Linux(x86)：https://developer.huawei.com/consumer/cn/download/command-line-tools-for-hmos
#      解压到 $TOOLS_ROOT（默认 /home/$USER/harmony-tools/command-line-tools）
#      —— 该包**自带 SDK 与 hdc**，不需要再跑 sdkmgr 下载
#   2. Node 来自工具链自带（$TOOLS_ROOT/tool/node），不要用系统 Node
#
# 为什么要在 ASCII 路径下构建：
#   hvigor 报 00306003「Invalid project path」—— 路径里不能有中文（本仓库在 `桌面/项目/班级站群` 下）。
#   所以脚本先把 harmony/ 同步到 $BUILD_DIR（纯 ASCII）再编译。
#
# 用法：
#   bash harmony/scripts/build-locally.sh            # 构建（产出 unsigned hap）
#   bash harmony/scripts/build-locally.sh assembleHap --mode module -p product=default
set -uo pipefail

TOOLS_ROOT="${TOOLS_ROOT:-$HOME/harmony-tools/command-line-tools}"
BUILD_DIR="${BUILD_DIR:-$HOME/harmony-build}"
SRC="$(cd "$(dirname "$0")/.." && pwd)"

[ -d "$TOOLS_ROOT/bin" ] || { echo "找不到工具链：$TOOLS_ROOT（设 TOOLS_ROOT 指过去）" >&2; exit 2; }

echo "==> 同步到 ASCII 路径：$BUILD_DIR"
mkdir -p "$BUILD_DIR"
rsync -a --delete \
  --exclude 'node_modules' --exclude 'oh_modules' --exclude '.hvigor' --exclude 'build' \
  "$SRC/" "$BUILD_DIR/"

printf 'sdk.dir=%s/sdk\n' "$TOOLS_ROOT" > "$BUILD_DIR/local.properties"

cd "$BUILD_DIR" || exit 1
export PATH="$TOOLS_ROOT/bin:$PATH"
export DEVECO_SDK_HOME="$TOOLS_ROOT/sdk"

echo "==> 构建"
hvigorw "${@:-assembleHap}" --mode module -p product=default

HAP=$(find entry/build -name '*.hap' | head -1)
if [ -n "$HAP" ]; then
  echo
  echo "==> 产物：$BUILD_DIR/$HAP"
  ls -lh "$HAP"
  echo "    注意：这是 **unsigned** 包，装真机/云机前需要签名（AGC 证书 + Profile）"
fi
