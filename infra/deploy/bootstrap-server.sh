#!/bin/bash
# ============================================================================
# ClassPlus 测试服务器初始化（幂等，可重复执行）
#
# 目标机实测（2026-12-01）：Ubuntu 24.04.1 · 1 核 · 961MB RAM + 1.4G swap · 40G 盘
# 用法：以 root 执行  bash bootstrap-server.sh
#
# 已在本机验证过的落地内容：
#   nginx 1.24 · PostgreSQL 16.15 · Redis 7.0.15 · Node 22.23.5 · pnpm 12.25.1
#
# 注意：
#   - 本脚本不安装 MinIO / Casdoor。1 核 961MB 上先跑核心栈，MinIO 待 P3 文件域
#     接入时再评估（届时优先考虑拆到独立机器）。Casdoor 作为第三方登入，随 P1 接入。
#   - 数据库与 Redis 口令由本机 openssl 生成，只写 /etc/classplus/api.env（600），
#     不回显、不入库。
# ============================================================================
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
APP_DOMAIN="${APP_DOMAIN:-classplus.example.com}"
WEB_ROOT="${WEB_ROOT:-/var/www/classplus}"

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

say "1/6 基础包"
apt-get update -qq
apt-get install -y -qq nginx postgresql redis-server certbot python3-certbot-nginx \
  curl ca-certificates gnupg git

say "2/6 Node 22 + pnpm（已装则跳过）"
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/ns.sh
  bash /tmp/ns.sh >/dev/null 2>&1
  apt-get install -y -qq nodejs
fi
corepack enable >/dev/null 2>&1 || true
corepack prepare pnpm@latest --activate >/dev/null 2>&1 || true
echo "node $(node -v) / pnpm $(pnpm -v 2>/dev/null || echo '-')"

say "3/6 PostgreSQL（为 961MB 调优）"
mkdir -p /etc/postgresql/16/main/conf.d
cat > /etc/postgresql/16/main/conf.d/90-classplus.conf <<'EOF'
# ClassPlus · 1 核 961MB 实测调优
shared_buffers = 96MB
effective_cache_size = 256MB
work_mem = 4MB
maintenance_work_mem = 48MB
max_connections = 40
wal_buffers = 4MB
random_page_cost = 1.1
log_min_duration_statement = 800
EOF

PGPASS=""
if [ -f /etc/classplus/api.env ]; then
  PGPASS="$(grep -oP '(?<=classplus:)[^@]+' /etc/classplus/api.env || true)"
fi
[ -n "$PGPASS" ] || PGPASS="$(openssl rand -hex 24)"

su - postgres -c "psql -tAc \"SELECT 1 FROM pg_roles WHERE rolname='classplus'\"" | grep -q 1 \
  && su - postgres -c "psql -c \"ALTER ROLE classplus LOGIN PASSWORD '${PGPASS}'\"" >/dev/null \
  || su - postgres -c "psql -c \"CREATE ROLE classplus LOGIN PASSWORD '${PGPASS}'\"" >/dev/null
su - postgres -c "psql -tAc \"SELECT 1 FROM pg_database WHERE datname='classplus'\"" | grep -q 1 \
  || su - postgres -c "createdb -O classplus classplus"
systemctl restart postgresql

say "4/6 Redis（48MB 上限，不持久化）"
R=/etc/redis/redis.conf
if ! grep -q 'ClassPlus 调优' "$R"; then
  cat >> "$R" <<'EOF'

# ---- ClassPlus 调优（1 核 961MB）----
maxmemory 48mb
maxmemory-policy allkeys-lru
save ""
appendonly no
EOF
fi
sed -i 's/^bind .*/bind 127.0.0.1 ::1/' "$R"
systemctl restart redis-server

say "5/6 环境变量（/etc/classplus/api.env，600）"
umask 077
mkdir -p /etc/classplus
cat > /etc/classplus/api.env <<EOF
NODE_ENV=production
PORT=3000
DATABASE_URL="postgresql://classplus:${PGPASS}@127.0.0.1:5432/classplus"
PGHOST=127.0.0.1
PGPORT=5432
PGUSER=classplus
PGPASSWORD=${PGPASS}
PGDATABASE=classplus
REDIS_URL="redis://127.0.0.1:6379/0"
EOF
chmod 600 /etc/classplus/api.env

say "6/6 Nginx 站点（$APP_DOMAIN）"
mkdir -p "$WEB_ROOT"
if [ ! -f "$WEB_ROOT/index.html" ]; then
  printf '<!doctype html><meta charset=utf-8><title>ClassPlus</title><p>ClassPlus 测试环境就绪，应用待部署。' \
    > "$WEB_ROOT/index.html"
fi
sed "s/classplus\.example\.com/${APP_DOMAIN}/g" \
  "$(dirname "$0")/../nginx/classplus.conf" > /etc/nginx/sites-available/classplus.conf
ln -sf /etc/nginx/sites-available/classplus.conf /etc/nginx/sites-enabled/classplus.conf
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx

say "完成。验收："
echo "  node $(node -v)"
echo -n "  PG   "; set -a; . /etc/classplus/api.env; set +a; psql -tAc "show server_version"
echo "  Redis $(redis-cli ping) / maxmemory=$(redis-cli config get maxmemory | tail -1)"
echo "  站点 curl -H 'Host: $APP_DOMAIN' http://127.0.0.1/  → 期望 200"
echo
echo "  证书（需 DNS A 记录已指向本机后执行）："
echo "    certbot --nginx -d $APP_DOMAIN --redirect --agree-tos -m <你的邮箱> -n"
