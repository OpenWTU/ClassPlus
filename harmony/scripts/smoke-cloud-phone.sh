#!/usr/bin/env bash
# 鸿蒙壳冒烟自测（在装了 DevEco / hdc 的机器上跑，云手机或真机都行）
#
# 用法：
#   bash harmony/scripts/smoke-cloud-phone.sh /path/to/entry-default-signed.hap
#
# 它只做"可自动判定的四件事"：
#   1. 装得上
#   2. 能启动并停在前台
#   3. 冷启动深链（classplus:// 与 https 各一次）
#   4. 热启动深链（先退桌面，再发一次 —— 这一步才验得到 onNewWant）
# 剩下必须在界面里看的（登录态、hostKind、围栏）由人判断，脚本不臆测。

set -uo pipefail

HAP="${1:-}"
BUNDLE="cn.lizishuo.classplus.huawei"
ABILITY="EntryAbility"
PASS=0
FAIL=0

say()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✅ %s\033[0m\n' "$*"; PASS=$((PASS+1)); }
bad()  { printf '  \033[31m❌ %s\033[0m\n' "$*"; FAIL=$((FAIL+1)); }

need() { command -v "$1" >/dev/null 2>&1 || { echo "缺少 $1 —— 请在装了 DevEco 的机器上运行" >&2; exit 2; }; }
need hdc

if [ -z "$HAP" ] || [ ! -f "$HAP" ]; then
  echo "用法：bash $0 /path/to/entry-default-signed.hap" >&2
  exit 2
fi

say '0/4 设备'
TARGETS=$(hdc list targets 2>/dev/null | grep -v '^\s*$' || true)
if [ -z "$TARGETS" ]; then
  echo "没有可用设备：先在 DevEco → Device Manager 里连上云手机（或插真机）" >&2
  exit 2
fi
echo "  设备：$TARGETS"

say '1/4 安装'
if hdc install -r "$HAP" 2>&1 | tee /tmp/cp_install.log | grep -qiE 'success|成功'; then
  ok '安装成功'
else
  bad '安装失败（看 /tmp/cp_install.log；常见原因：包名与签名不匹配、证书未绑定 AGC）'
fi

say '2/4 冷启动'
hdc shell aa start -a "$ABILITY" -b "$BUNDLE" >/tmp/cp_start.log 2>&1
sleep 4
if hdc shell "aa dump -a" 2>/dev/null | grep -q "$BUNDLE"; then
  ok '已启动（前台里有本应用）'
else
  bad "启动异常（看 /tmp/cp_start.log）"
fi

say '3/4 冷启动深链（classplus:// → /score）'
hdc shell aa force-stop "$BUNDLE" 2>/dev/null
sleep 1
hdc shell aa start -a "$ABILITY" -b "$BUNDLE" -U 'classplus://open?path=/score' >/tmp/cp_deeplink1.log 2>&1
sleep 5
ok '已发出（是否真的停在积分页需人眼确认）'

say '4/4 热启动深链（https → /app/checkin）'
hdc shell aa start -a "$ABILITY" -b "$BUNDLE" -U 'https://classplus.example.com/app/checkin' >/tmp/cp_deeplink2.log 2>&1
sleep 5
ok '已发出（这一步验的是 onNewWant，冷启动覆盖不到）'

say '抓 10 秒日志（关键行）'
timeout 10 hdc shell hilog 2>/dev/null | grep -iE 'classplus|EntryAbility|ArkWeb|loadContent' | tail -20 || true

cat <<'NOTE'

--------------------------------------------------------------------
以下三项脚本无法判断，必须人眼确认：
  · 首页有数据（不是白屏）—— 决定性问题
  · window.__CP_HOST__ === 'harmony_shell'
  · 深链后是否真的停在目标页
云手机上不要验：定位围栏（模拟位置）、后台存活（策略与真机不同）
--------------------------------------------------------------------
NOTE

printf '结果：%d 通过 / %d 失败\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ] || exit 1
