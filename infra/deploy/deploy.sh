#!/bin/bash
# ============================================================================
# ClassPlus 部署（本地构建 → 单文件包 → 服务器解包 → 重启 → 验收）
#
# 为什么不用 rsync 同步 node_modules：
#   公网 rsync 222MB 目录树会以 code 255 中断（实测多次）。改为打成 50MB 的
#   tar 单文件用 rsync --partial 传，断点可续，90 秒传完。
#
# 为什么单独注入 .prisma：
#   `pnpm deploy --prod` 不执行 prisma generate，生成的客户端不在包内，
#   服务启动会报 Cannot find module '.prisma/client/default'。
#
# 用法：
#   bash infra/deploy/deploy.sh            # 完整部署
#   bash infra/deploy/deploy.sh --build    # 只本地构建
#   bash infra/deploy/deploy.sh --no-smoke # 跳过远端验收
# ============================================================================
set -uo pipefail

HOST="${CP_HOST:-203.0.113.20}"
KEY="${CP_KEY:-$HOME/.ssh/classplus_test}"
# 直连被封时（fail2ban/云防护，表现为 TCP 通但 KEX 被断），可用 CP_JUMP 走跳板：
#   CP_JUMP=203.0.113.10 bash infra/deploy/deploy.sh
# 跳板只做 TCP 转发，私钥始终在本机签名，不落到跳板机上。
JUMP_OPT=()
if [ -n "${CP_JUMP:-}" ]; then
  # ProxyJump 的认证走 ssh-agent 或 ~/.ssh/config；这里显式指定跳板私钥
  JUMP_OPT=(-o "ProxyJump=root@${CP_JUMP}" -o "IdentityFile=${CP_JUMP_KEY:-$HOME/.ssh/classplus_deploy}")
  echo "  经跳板 ${CP_JUMP} 连接（直连被阻断时使用）"
fi

SSH_OPTS=(-i "$KEY" -o BatchMode=yes -o ConnectTimeout=20 -o UserKnownHostsFile=/tmp/cp_known_hosts
          -o ServerAliveInterval=15 -o ServerAliveCountMax=6 "${JUMP_OPT[@]}")
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REL_DIR=/tmp/cp-api-release
REL_TGZ=/tmp/cp-api-release.tgz

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

cd "$ROOT" || die "无法进入仓库根"

say "1/7 本地构建"
pnpm --filter @classplus/shared build || die "shared 构建失败"
pnpm --filter @classplus/db build || die "db 构建失败"
pnpm --filter @classplus/api build || die "api 构建失败"
pnpm --filter @classplus/web build || die "web 构建失败"

[ "${1:-}" = "--build" ] && { say "只构建，结束"; exit 0; }

say "2/7 生成生产包"
rm -rf "$REL_DIR"
pnpm --filter @classplus/api deploy --prod "$REL_DIR" >/dev/null || die "pnpm deploy 失败"
rm -rf "$REL_DIR/src" "$REL_DIR/tsconfig.json" "$REL_DIR/pnpm-workspace.yaml" "$REL_DIR/pnpm-lock.yaml"

say "3/7 注入 Prisma 生成客户端"
PRISMA_SRC=$(find node_modules/.pnpm -maxdepth 6 -type d -path '*@prisma+client*/node_modules/.prisma' 2>/dev/null | head -1)
[ -n "$PRISMA_SRC" ] || die "找不到已生成的 .prisma（先跑 pnpm --filter @classplus/db exec prisma generate）"
PRISMA_DST=$(find "$REL_DIR/node_modules/.pnpm" -maxdepth 6 -type d -path '*@prisma+client*/node_modules' 2>/dev/null | head -1)
[ -n "$PRISMA_DST" ] || die "生产包里没有 @prisma/client"
cp -a "$PRISMA_SRC" "$PRISMA_DST/.prisma"
echo "  已注入 $(du -sh "$PRISMA_DST/.prisma" | cut -f1)"

say "4/7 打包并传输"
tar czf "$REL_TGZ" -C "$REL_DIR" . || die "打包失败"
echo "  包大小 $(du -h "$REL_TGZ" | cut -f1)"
# 坑：--append-verify 在目标与源**大小相同**时会直接跳过（不比对内容）。
# 我们的包每次都是 ~59MB，很容易撞上，结果部署了旧代码却报成功。
# 所以：先删远端旧包，再普通续传，最后用 sha256 校验真的传对了。
ssh "${SSH_OPTS[@]}" "root@$HOST" 'rm -f /tmp/cp-api-release.tgz' || die "清理远端旧包失败"
rsync -a --partial --timeout=180 -e "ssh ${SSH_OPTS[*]}" \
  "$REL_TGZ" "root@$HOST:/tmp/" || die "传输失败"

LOCAL_SHA=$(sha256sum "$REL_TGZ" | cut -d' ' -f1)
REMOTE_SHA=$(ssh "${SSH_OPTS[@]}" "root@$HOST" 'sha256sum /tmp/cp-api-release.tgz | cut -d" " -f1')
[ "$LOCAL_SHA" = "$REMOTE_SHA" ] || die "包校验失败（本地 $LOCAL_SHA / 远端 $REMOTE_SHA）"
echo "  sha256 校验通过 ${LOCAL_SHA:0:12}…"

say "5/7 服务器解包"
ssh "${SSH_OPTS[@]}" "root@$HOST" "bash -s" <<'REMOTE'
set -e
rm -rf /opt/classplus/api.new
mkdir -p /opt/classplus/api.new
tar xzf /tmp/cp-api-release.tgz -C /opt/classplus/api.new
rm -rf /opt/classplus/api.old
mv /opt/classplus/api /opt/classplus/api.old 2>/dev/null || true
mv /opt/classplus/api.new /opt/classplus/api
rm -rf /opt/classplus/api.old
id -u classplus >/dev/null 2>&1 || useradd --system --home /opt/classplus --shell /usr/sbin/nologin classplus
chown -R classplus:classplus /opt/classplus
REMOTE
[ $? -ne 0 ] && die "远端解包失败"

# ---------------------------------------------------------------------------
# 数据库迁移
#
# 这一段原来没有 —— 新增表/列只靠手工 psql，很容易"代码发了、库没改"，
# 结果是 API 启动后每个请求都 500（Prisma 找不到列）。
#
# 放在"解包之后、重启之前"：
#   · 解包后才有新的 prisma/migrations 可用
#   · 重启前执行，新进程起来时库已经是新结构
#
# `migrate deploy` 只跑未应用的迁移，幂等；已应用过的会跳过。
# ---------------------------------------------------------------------------
say "5.5/7 数据库迁移"
if [ "${CP_SKIP_MIGRATE:-}" = "1" ]; then
  echo "  CP_SKIP_MIGRATE=1 → 跳过（应急发版用；确保库结构已经手动对齐）"
else
ssh "${SSH_OPTS[@]}" "root@$HOST" "bash -s" <<'REMOTE'
set -e
cd /opt/classplus/api
# DATABASE_URL 只在 systemd 的 EnvironmentFile 里，命令行拿不到 → 显式加载
set -a
. /etc/classplus/api.env
set +a

# 用生产包里自带的 prisma CLI（apps/api/package.json 的 dependencies.prisma），
# 不要在服务器上 npx —— 那会联网下载，部署机经常没有出网。
# schema 与 migrations 由 pnpm deploy 随 @classplus/db 一起带过来。
SCHEMA=node_modules/@classplus/db/prisma/schema.prisma
[ -f "$SCHEMA" ] || { echo "  找不到 $SCHEMA，跳过迁移"; exit 0; }

node node_modules/prisma/build/index.js migrate deploy --schema "$SCHEMA" 2>&1 | tail -20
REMOTE
[ $? -ne 0 ] && die "数据库迁移失败（已停止发布，旧版本仍在运行）"
fi

say "6/7 同步前端与 unit"
# 前端分三步发，避免「HTML 已更新、它引用的 assets 还没传完」的空窗：
# 真实场景里学生正在扫码，那一秒打开就是白屏 + 错误页。
#   ① 先把新的 assets 传上去（只增不删，旧文件还在，老页面照常工作）
#   ② 同步其余文件并清理（排除 index.html）
#   ③ 最后切 index.html —— 这一刻起新版本才对外生效
rsync -a -e "ssh ${SSH_OPTS[*]}" apps/web/dist/assets/ "root@$HOST:/var/www/classplus/assets/" || die "前端 assets 同步失败"
rsync -a --delete --exclude index.html -e "ssh ${SSH_OPTS[*]}" apps/web/dist/ "root@$HOST:/var/www/classplus/" || die "前端同步失败"
rsync -a -e "ssh ${SSH_OPTS[*]}" apps/web/dist/index.html "root@$HOST:/var/www/classplus/index.html" || die "前端入口切换失败"
scp -q -i "$KEY" -o UserKnownHostsFile=/tmp/cp_known_hosts \
  infra/deploy/classplus-api.service "root@$HOST:/etc/systemd/system/classplus-api.service"
ssh "${SSH_OPTS[@]}" "root@$HOST" "
chown -R www-data:www-data /var/www/classplus
systemctl daemon-reload && systemctl restart classplus-api && sleep 4
echo -n '  service : '; systemctl is-active classplus-api
echo -n '  health  : '; curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/api/health
echo -n '  https   : '; curl -s -o /dev/null -w '%{http_code}\n' https://classplus.example.com/
"

[ "${1:-}" = "--no-smoke" ] && { say "跳过验收"; exit 0; }

say "7/7 远端验收"
scp -q -i "$KEY" -o UserKnownHostsFile=/tmp/cp_known_hosts infra/scripts/smoke.sh "root@$HOST:/tmp/cp-smoke.sh"
ssh "${SSH_OPTS[@]}" "root@$HOST" "CP_API=https://classplus.example.com bash /tmp/cp-smoke.sh" | tail -8

say "部署完成"
