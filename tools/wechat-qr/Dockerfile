# 可复现的 WeChatQRCode Web WASM 构建环境
#   docker build -f tools/wechat-qr/Dockerfile -t classplus-wechat-qr .
#   docker run --rm -v "$PWD/tools/wechat-qr/dist:/out" classplus-wechat-qr
# 日常发布不需要 Docker；产物已提交在 apps/web/src/features/wechat-qr/vendor。
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates git curl python3 cmake ninja-build build-essential \
      unzip zip xz-utils && rm -rf /var/lib/apt/lists/*
WORKDIR /tools
COPY tools/wechat-qr /tools/wechat-qr
ENV OUT_DIR=/out WECHAT_QR_WORK_DIR=/build .local/bin:/root/.local/bin
RUN mkdir -p /out
CMD ["bash", "/tools/wechat-qr/build-web.sh"]
