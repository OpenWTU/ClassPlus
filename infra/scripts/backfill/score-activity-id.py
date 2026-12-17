#!/usr/bin/env python3
"""
回填 score_entry.activity_id（2026-12-06 一次性数据修复）。

背景：旧站 score.score_entries 导入时 activity_bonus / leave_exempt 两类
没回填 activity_id，导致：
  · 结算中心按活动统计看不到这部分
  · 导出单活动明细缺记录
总分不受影响（那些分录本来就在），但按活动归属是错的。

匹配键：person_sno + category + delta + created_at
  注意新库 created_at 对应旧站的 **created_at**，不是 occurred_at
  （activity_bonus 两者恰好相同，leave_exempt 不同 —— 第一版用 occurred_at 只匹配上 27/56）。

用法（在生产机执行）：
  mysql -N -B -e "SELECT username, rule_code, delta,
      DATE_FORMAT(created_at,'%Y-%m-%d %H:%i:%s'), activity_id
    FROM score.score_entries WHERE activity_id IS NOT NULL AND status='active';" > /tmp/old_score2.tsv
  python3 score-activity-id.py

结果：回填 56 条（27 activity_bonus + 29 leave_exempt），
      剩余 12 条 manual_delta 无活动归属（手动加分，正常）。
"""
import subprocess, sys
ENV = {'PGPASSWORD':'de703395a6ea5c904617e1da9f4580c01bc1a30d740ed943','PATH':'/usr/bin:/bin'}
def sql(q):
    r = subprocess.run(['psql','-h','127.0.0.1','-U','classplus','-d','classplus','-tAc',q],
                       capture_output=True, text=True, env=ENV)
    if r.returncode != 0:
        print('SQL ERROR:', r.stderr[:400]); sys.exit(1)
    return r.stdout.strip()

rows = []
with open('/tmp/old_score2.tsv', encoding='utf-8') as f:
    for line in f:
        p = line.rstrip('\n').split('\t')
        if len(p) != 5: continue
        rows.append((p[0], p[1], int(p[2]), p[3], p[4]))

print(f'旧站记录 {len(rows)} 条；新库待回填 {sql("SELECT count(*) FROM score_entry WHERE activity_id IS NULL;")} 条')

values = ",\n".join(f"('{s}','{c}',{d},'{t}'::timestamp,{a})" for s,c,d,t,a in rows)
upd = f"""
WITH old(sno,cat,delta,at,aid) AS (VALUES {values})
UPDATE score_entry s SET activity_id = old.aid
  FROM old
 WHERE s.person_sno=old.sno AND s.category=old.cat
   AND s.delta=old.delta AND s.created_at=old.at
   AND s.activity_id IS NULL;
"""
r = subprocess.run(['psql','-h','127.0.0.1','-U','classplus','-d','classplus','-tAc',upd],
                   capture_output=True, text=True, env=ENV)
print('UPDATE:', r.stdout.strip() or r.stderr[:300])
print(f'回填后仍为空: {sql("SELECT count(*) FROM score_entry WHERE activity_id IS NULL;")} 条')

print('\n=== 各活动积分（对比旧站）===')
print(sql("SELECT activity_id, count(*), sum(delta) FROM score_entry GROUP BY 1 ORDER BY 1 NULLS LAST;"))
print('\n=== 仍为空的按类别 ===')
print(sql("SELECT category, count(*), sum(delta) FROM score_entry WHERE activity_id IS NULL GROUP BY 1;"))
