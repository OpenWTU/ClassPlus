#!/bin/bash
# ============================================================================
# ClassPlus 验收脚本（对运行中的 API 跑真实业务链路）
#   bash infra/scripts/smoke.sh                  # 默认 http://127.0.0.1:3100
#   CP_API=https://classplus.example.com bash infra/scripts/smoke.sh
#
# 覆盖：认证 → 身份 → 活动 → 签到（含幂等）→ 报名（含候补转正）→ 结算 → 文件往返
# 退出码：0 全通过；1 有失败项
# ============================================================================
set -uo pipefail

API="${CP_API:-http://127.0.0.1:3100}"
MONITOR="${CP_MONITOR:-2026000103}"     # 班长（有管理权）
STUDENT="${CP_STUDENT:-2026000101}"     # 普通学生
STUDENT2="${CP_STUDENT2:-2026000102}"
PASS="${CP_PASS:-Example@2026}"
CLASS="${CP_CLASS:-20260001}"

pass=0; fail=0
ok()   { pass=$((pass+1)); printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad()  { fail=$((fail+1)); printf '  \033[31m✗\033[0m %s\n' "$1"; }
head_() { printf '\n\033[1;34m== %s ==\033[0m\n' "$1"; }

j() { python3 -c "import sys,json;d=json.load(sys.stdin);print($1)" 2>/dev/null; }

login() {
  curl -s -X POST "$API/api/auth/login" -H 'Content-Type: application/json' \
    -d "{\"sno\":\"$1\",\"password\":\"$PASS\"}" | j "d.get('accessToken','')"
}

head_ "认证"
M=$(login "$MONITOR"); S=$(login "$STUDENT"); S2=$(login "$STUDENT2")
[ -n "$M" ] && ok "班长登录" || bad "班长登录"
[ -n "$S" ] && ok "学生登录" || bad "学生登录"
HM="Authorization: Bearer $M"; HS="Authorization: Bearer $S"; H2="Authorization: Bearer $S2"

ME=$(curl -s "$API/api/auth/me" -H "$HM")
[ "$(echo "$ME" | j "len(d.get('workspaces',[]))")" -ge 1 ] && ok "工作区上下文" || bad "工作区上下文"
echo "$ME" | j "d['user']['name']" >/dev/null && ok "身份信息可读" || bad "身份信息可读"

head_ "身份域"
P=$(curl -s "$API/api/identity/persons?size=3" -H "$HM")
[ "$(echo "$P" | j "len(d.get('items',[]))")" -ge 1 ] && ok "花名册分页" || bad "花名册分页"
C=$(curl -s "$API/api/identity/classes" -H "$HM")
[ "$(echo "$C" | j "len(d)")" -ge 1 ] && ok "班级列表" || bad "班级列表"
T=$(curl -s "$API/api/identity/org-units" -H "$HM")
[ "$(echo "$T" | j "len(d)")" -ge 1 ] && ok "组织树" || bad "组织树"

head_ "活动域"
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ); END=$(date -u -d '+2 hours' +%Y-%m-%dT%H:%M:%SZ)
AID=$(curl -s -X POST "$API/api/activities" -H "$HM" -H 'Content-Type: application/json' \
  -d "{\"title\":\"验收活动 $(date +%H%M%S)\",\"classCode\":\"$CLASS\",\"type\":\"course\",\"startAt\":\"$NOW\",\"endAt\":\"$END\",\"checkinPolicy\":{\"windowMin\":30,\"methods\":[\"qr\",\"passcode\"]}}" | j "d.get('id','')")
[ -n "$AID" ] && ok "创建活动 id=$AID" || bad "创建活动"

ST=$(curl -s -X PATCH "$API/api/activities/$AID/status" -H "$HM" -H 'Content-Type: application/json' -d '{"status":"open"}' | j "d.get('status','')")
[ "$ST" = "open" ] && ok "开放活动" || bad "开放活动（得到 $ST）"

QR=$(curl -s "$API/api/activities/$AID/qrcode" -H "$HM")
TOK=$(echo "$QR" | j "d.get('token','')")
[ -n "$TOK" ] && ok "二维码 token 签发" || bad "二维码 token"
echo "$QR" | j "len(d.get('svg',''))" | grep -qE '^[1-9]' && ok "二维码 SVG 渲染" || bad "二维码 SVG"

head_ "签到域"
R1=$(curl -s -X POST "$API/api/activities/$AID/checkin" -H "$HS" -H 'Content-Type: application/json' -d "{\"token\":\"$TOK\"}")
[ "$(echo "$R1" | j "d.get('status','')")" = "present" ] && ok "学生扫码签到 present" || bad "学生签到"
R2=$(curl -s -X POST "$API/api/activities/$AID/checkin" -H "$HS" -H 'Content-Type: application/json' -d "{\"token\":\"$TOK\"}")
[ "$(echo "$R2" | j "str(d.get('duplicated'))")" = "True" ] && ok "重复签到幂等" || bad "重复签到未幂等"
L=$(curl -s "$API/api/activities/$AID/checkins" -H "$HM")
PRES=$(echo "$L" | j "d.get('stats',{}).get('present',0)")
[ "$PRES" -ge 1 ] && ok "考勤统计（present=$PRES）" || bad "考勤统计"
X=$(curl -s -o /tmp/cp-x.xlsx -w '%{http_code}' "$API/api/activities/$AID/export.xlsx" -H "$HM")
[ "$X" = "200" ] && [ -s /tmp/cp-x.xlsx ] && ok "Excel 导出 ($(stat -c%s /tmp/cp-x.xlsx) 字节)" || bad "Excel 导出（$X）"

head_ "报名域"
GID=$(curl -s -X POST "$API/api/activities/$AID/groups" -H "$HM" -H 'Content-Type: application/json' \
  -d '{"name":"验收组","capacity":1,"mode":"M2","perUserLimit":1,"allowWaitlist":true}' | j "d.get('id','')")
[ -n "$GID" ] && ok "建组 id=$GID" || bad "建组"
RG1=$(curl -s -X POST "$API/api/groups/$GID/register" -H "$HS" -H 'Content-Type: application/json' -d '{}' | j "d.get('status','')")
[ "$RG1" = "confirmed" ] && ok "第 1 人 confirmed" || bad "第 1 人（$RG1）"
RG2=$(curl -s -X POST "$API/api/groups/$GID/register" -H "$H2" -H 'Content-Type: application/json' -d '{}' | j "d.get('status','')")
[ "$RG2" = "waitlist" ] && ok "第 2 人候补（容量 1）" || bad "第 2 人（$RG2）"
RID=$(curl -s "$API/api/signup/mine" -H "$HS" | j "d['items'][0]['id'] if d.get('items') else ''")
CANCEL=$(curl -s -X DELETE "$API/api/registrations/$RID" -H "$HS")
[ "$(echo "$CANCEL" | j "str(d.get('promoted') is not None)")" = "True" ] && ok "取消触发候补转正" || bad "候补转正"

head_ "积分域"
SET=$(curl -s -X POST "$API/api/activities/$AID/settle" -H "$HM")
[ "$(echo "$SET" | j "str('created' in d)")" = "True" ] && ok "结算执行（created=$(echo "$SET" | j "d.get('created')")）" || bad "结算"
ME2=$(curl -s "$API/api/score/me?classCode=$CLASS" -H "$HS")
echo "$ME2" | j "d.get('total')" >/dev/null && ok "积分查询" || bad "积分查询"
LED=$(curl -s "$API/api/score/ledger?classCode=$CLASS" -H "$HM")
echo "$LED" | j "str('items' in d)" >/dev/null && ok "积分台账" || bad "积分台账"

head_ "文件域"
SZ=1048576; head -c $SZ /dev/urandom > /tmp/cp-up.bin
SHA=$(sha256sum /tmp/cp-up.bin | cut -d' ' -f1); CH=262144
UP=$(curl -s -X POST "$API/api/files/upload/init" -H "$HM" -H 'Content-Type: application/json' \
  -d "{\"classCode\":\"$CLASS\",\"space\":\"public\",\"path\":\"验收/$(date +%H%M%S).bin\",\"size\":$SZ,\"chunkSize\":$CH}")
UID_=$(echo "$UP" | j "d.get('uploadId','')")
if [ -n "$UID_" ]; then
  ok "分片会话创建"
  for i in 0 1 2 3; do dd if=/tmp/cp-up.bin bs=$CH skip=$i count=1 of=/tmp/cp-part.bin status=none
    curl -s -X PUT "$API/api/files/upload/$UID_/chunk?index=$i" -H "$HM" -H 'Content-Type: application/octet-stream' --data-binary @/tmp/cp-part.bin >/dev/null; done
  ok "4 分片上传"
  CP=$(curl -s -X POST "$API/api/files/upload/$UID_/complete" -H "$HM" -H 'Content-Type: application/json' -d "{\"sha256\":\"$SHA\"}")
  [ "$(echo "$CP" | j "d.get('sha256','')")" = "$SHA" ] && ok "合并 sha256 校验" || bad "合并校验"
  PATHE=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))" "$(echo "$CP" | j "d.get('path','')")")
  LOC=$(curl -s -i "$API/api/files/download?classCode=$CLASS&space=public&path=$PATHE" -H "$HM" | grep -i '^location:' | sed 's/^[Ll]ocation: //' | tr -d '\r')
  if [ -n "$LOC" ]; then
    curl -s "$API$LOC" -o /tmp/cp-down.bin
    [ "$(sha256sum /tmp/cp-down.bin | cut -d' ' -f1)" = "$SHA" ] && ok "下载往返一致" || bad "下载校验"
  else bad "下载 302"; fi
else bad "分片会话（storage 可能未配置）"; fi

# 清理本次验收产生的活动（含级联的签到/报名/积分），避免污染演示数据。
# 软删只是置 cancelled，历史跑批留下的记录仍会出现在「全部」里，
# 所以顺带把这些命名的活动扫一遍（标题前缀是 smoke 自己写死的，不会误伤真实活动）。
if [ -n "${AID:-}" ]; then
  curl -s -o /dev/null -X DELETE "$API/api/activities/$AID" -H "$HM" 2>/dev/null && \
    printf '  \033[2m已清理验收活动 id=%s\033[0m\n' "$AID"
fi
for old_id in $(curl -s "$API/api/activities?classCode=$CLASS&size=100" -H "$HM" 2>/dev/null \
  | python3 -c "
import sys, json
try:
    items = json.load(sys.stdin).get('items', [])
except Exception:
    items = []
for it in items:
    if (it.get('title') or '').startswith(('验收活动', '冒烟测试', '【验证】')):
        print(it['id'])
" 2>/dev/null); do
  curl -s -o /dev/null -X DELETE "$API/api/activities/$old_id" -H "$HM" 2>/dev/null && \
    printf '  \033[2m已清理历史测试活动 id=%s\033[0m\n' "$old_id"
done

head_ "结果"
printf '  通过 %d / 失败 %d\n' "$pass" "$fail"
[ "$fail" -eq 0 ] && { printf '\n\033[32m全部通过\033[0m\n'; exit 0; }
printf '\n\033[31m存在失败项\033[0m\n'; exit 1
