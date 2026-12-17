#!/usr/bin/env python3
"""
导入旧站请假记录（2026-12-06 一次性数据迁移）。

旧站有两张表：
  score.leaves        55 条（52 approved / 3 rejected）
  score.leave_targets 61 条 —— 一条请假可以覆盖多个活动，本来就是「按活动请假」

新库 score_leave 加 activity_id 后结构与之一致，于是按 target 展开：
  每条 leave × 每个 target = 一条 score_leave

字段映射：
  username → person_sno      display_name → person_name
  activity_id → leave_targets.activity_id
  start_at/end_at → 活动的 start/end（活动不存在时退回 activity_start_at，
                    注意旧站时间是本地时间，需 -8h 转 UTC）
  reason → "事假：xxx"（旧站 category + reason 拼起来）
  officer_*/leader_* → 原样，created_at/updated_at ← submitted_at

活动 88 在新库不存在，它的 9 条 target 保留为时段式（activity_id 为空）。

用法（生产机）：
  mysql -N -B -e "SELECT id, username, display_name, category, IFNULL(reason,''), status, special,
      DATE_FORMAT(submitted_at,'%Y-%m-%d %H:%i:%s'),
      IFNULL(officer_by,''), IFNULL(DATE_FORMAT(officer_at,'%Y-%m-%d %H:%i:%s'),''), IFNULL(officer_note,''),
      IFNULL(leader_by,''), IFNULL(DATE_FORMAT(leader_at,'%Y-%m-%d %H:%i:%s'),''), IFNULL(leader_note,'')
    FROM score.leaves;" > /tmp/leaves.tsv
  mysql -N -B -e "SELECT leave_id, activity_id, IFNULL(activity_title,''),
      IFNULL(DATE_FORMAT(activity_start_at,'%Y-%m-%d %H:%i:%s'),'') FROM score.leave_targets;" > /tmp/leave_targets.tsv
  python3 leave-import.py

结果：插入 61 条（52 条带活动归属 + 9 条时段式），与原有 3 条合并共 64 条。
"""
import subprocess, sys
ENV = {'PGPASSWORD':'de703395a6ea5c904617e1da9f4580c01bc1a30d740ed943','PATH':'/usr/bin:/bin'}
def sql(q):
    r = subprocess.run(['psql','-h','127.0.0.1','-U','classplus','-d','classplus','-tAc',q],
                       capture_output=True, text=True, env=ENV)
    if r.returncode != 0:
        print('SQL ERROR:', r.stderr[:500]); sys.exit(1)
    return r.stdout.strip()

CLASS = '20260001'

# --- 旧站 leaves ---
leaves = {}
with open('/tmp/leaves.tsv', encoding='utf-8') as f:
    for line in f:
        p = line.rstrip('\n').split('\t')
        if len(p) < 14: continue
        leaves[p[0]] = {
            'sno': p[1], 'name': p[2], 'category': p[3], 'reason': p[4],
            'status': p[5], 'submitted': p[7],
            'officer_by': p[8], 'officer_at': p[9] or None, 'officer_note': p[10] or None,
            'leader_by': p[11], 'leader_at': p[12] or None, 'leader_note': p[13] or None,
        }
print(f'旧站请假 {len(leaves)} 条')

# --- leave_targets ---
targets = []
with open('/tmp/leave_targets.tsv', encoding='utf-8') as f:
    for line in f:
        p = line.rstrip('\n').split('\t')
        if len(p) < 4: continue
        targets.append({'leave_id': p[0], 'activity_id': p[1], 'title': p[2], 'start': p[3]})
print(f'活动关联 {len(targets)} 条')

# --- 活动是否存在 + 时间 ---
acts = {}
for row in sql("SELECT id, to_char(start_at,'YYYY-MM-DD HH24:MI:SS'), to_char(end_at,'YYYY-MM-DD HH24:MI:SS') FROM activity_activity;").splitlines():
    if not row.strip(): continue
    a = row.split('|')
    acts[a[0]] = (a[1], a[2])
print(f'新库活动 {len(acts)} 个')

def esc(v):
    if v is None: return 'NULL'
    return "'" + str(v).replace("'", "''") + "'"

rows, skipped_dup, no_act = [], 0, 0
for t in targets:
    lv = leaves.get(t['leave_id'])
    if not lv: continue
    aid = t['activity_id']
    if aid in acts:
        st, en = acts[aid]
        start = esc(st) + '::timestamp'
        end = esc(en) + '::timestamp'
        aid_sql = aid
    else:
        # 活动不存在（如 88）：保留为时段式，旧站时间是本地时间需转 UTC
        no_act += 1
        aid_sql = 'NULL'
        start = f"({esc(t['start'])}::timestamp - interval '8 hour')"
        end = f"({esc(t['start'])}::timestamp - interval '8 hour' + interval '2 hour')"

    # 去重：同人 + 同活动 + 同状态 已有就跳过
    dup = sql(f"SELECT 1 FROM score_leave WHERE person_sno={esc(lv['sno'])} AND status={esc(lv['status'])}"
              f" AND activity_id {'IS NULL' if aid_sql=='NULL' else '= '+aid_sql}"
              f" AND start_at = {start} LIMIT 1;")
    if dup.strip() == '1':
        skipped_dup += 1
        continue

    reason = (lv['category'] + '：' + lv['reason']) if lv['reason'] else lv['category']
    rows.append(
        f"({esc(lv['sno'])},{esc(lv['name'])},{esc(CLASS)},{aid_sql},{start},{end},"
        f"{esc(reason)},{esc(lv['status'])},"
        f"{esc(lv['officer_by'] or None)},{esc(lv['officer_at'])}::timestamp,{esc(lv['officer_note'])},"
        f"{esc(lv['leader_by'] or None)},{esc(lv['leader_at'])}::timestamp,{esc(lv['leader_note'])},"
        f"{esc(lv['submitted'])}::timestamp,{esc(lv['submitted'])}::timestamp)"
    )

print(f'待插入 {len(rows)} 条（重复跳过 {skipped_dup}，活动不存在保留时段式 {no_act}）')

if rows:
    ins = f"""
INSERT INTO score_leave
  (person_sno, person_name, class_code, activity_id, start_at, end_at, reason, status,
   officer_by, officer_at, officer_note, leader_by, leader_at, leader_note, created_at, updated_at)
VALUES {','.join(rows)};
"""
    r = subprocess.run(['psql','-h','127.0.0.1','-U','classplus','-d','classplus','-tAc',ins],
                       capture_output=True, text=True, env=ENV)
    print('INSERT:', r.stdout.strip() or r.stderr[:400])

print('\n=== 导入后 ===')
print('总数:', sql("SELECT count(*) FROM score_leave;"))
print('按状态:', sql("SELECT status::text, count(*) FROM score_leave GROUP BY 1;"))
print('有活动归属:', sql("SELECT count(*) FROM score_leave WHERE activity_id IS NOT NULL;"))
