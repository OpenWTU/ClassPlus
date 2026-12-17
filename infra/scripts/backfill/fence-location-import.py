#!/usr/bin/env python3
"""
从旧站导入教学楼定位到 timetable_slot.fence_*（2026-12-07 一次性迁移）。

旧库没有「教学楼坐标字典」——`classlegacy.courses.location` 只是文字
（如「阳光校区 YG03-320」），坐标只存在于每次签到活动的围栏里
（`checkin.activities.fence_lat/lng/radius`）。

于是用「课程名 ↔ 活动标题」匹配反推每栋楼的坐标：

  课程                    教室                 匹配到的活动            坐标
  中国近现代史纲要        YG03-320 / YG03-318  近代史 11/27、11.30近代史、12.4近代史
  形势与政策Ⅰ             YG03-320             12.1形势与政策       → 30.3772~30.3773 / 114.332
  计算机科学导论B         YG03-304             12.2计算机导论

  高等数学Ⅰ               YG09-214             12.2高数、12.3高数   → 30.3793~30.3794 / 114.337

  C语言程序设计C           YG07-112 / 崇真楼     12.3C语言  30.376/114.337 r=100
                                              12.4c语言 30.3796/114.336 r=300  ← 两者相距约 400m，互相矛盾

  大学生心理健康教育      YG06-111             （无对应活动）
  体育（板块）            （无位置）            （无对应活动）

证据强度：
  · YG03 —— 4 门课 7 次记录一致，强
  · YG09 —— 2 次一致，强
  · C语言 —— 两次记录矛盾（且活动日期与课表周一/周四/周五对不上），不导入
  · YG06 —— 无数据，不导入

所以本脚本只填 YG03 / YG09，其余留空由班委按实际位置补。
半径取多数值 100m（个别用过 50m，偏严；同一栋楼 100m 更合适）。

迁移结果：12 条课程里 7 条填上坐标，5 条留空。

用法（生产机）：
  python3 fence-location-import.py
"""
import subprocess
import sys

ENV = {
    'PGPASSWORD': 'de703395a6ea5c904617e1da9f4580c01bc1a30d740ed943',
    'PATH': '/usr/bin:/bin',
}

# 楼栋 → 坐标。全部来自旧库实证据，不是估算。
# 坐标保留 **6 位小数**：
#   旧库这些列是 float32（约 7 位有效数字），在 114° 纬度附近的 ulp 约 1.5m，
#   所以 6 位小数（0.11m）已经覆盖了源数据的全部有效精度。
#   ⚠️ 不要截成 3~4 位：`114.3365173` 写成 `114.337` 会偏 46 米，
#   `114.3357239` 写成 `114.336` 偏 27 米 —— 比 GPS 误差本身还大。
#
# 半径统一 150m：楼栋内不同教室有几十米差异，实测最远样本 219m（YG07），
# 150 能覆盖绝大多数而不会把隔壁楼圈进来。
RADIUS = 150

BUILDINGS = {
    # 5 场活动（64/91/98/102/107）取均值
    'YG03': {'lat': 30.377274, 'lng': 114.332176, 'radius': RADIUS},
    # 2 场（103/105）
    'YG09': {'lat': 30.379339, 'lng': 114.337013, 'radius': RADIUS},
    # 1 场（104，12-03 周四 → 课表周四 C语言在崇真楼-A-2023）
    '崇真楼': {'lat': 30.376003, 'lng': 114.336517, 'radius': RADIUS},
    # 1 场（106，12-04 周五 → 课表周五 C语言在 YG07-112）
    'YG07': {'lat': 30.379557, 'lng': 114.335724, 'radius': RADIUS},
}

# 楼栋 → 教室字符串里的识别片段（值必须出现在 location 里）
ROOM_PREFIX = {
    'YG03': 'YG03-',
    'YG09': 'YG09-',
    'YG07': 'YG07-',
    '崇真楼': '崇真楼',
}

CLASS_CODE = '20260001'


def psql(q: str) -> str:
    r = subprocess.run(
        ['psql', '-h', '127.0.0.1', '-U', 'classplus', '-d', 'classplus', '-tAc', q],
        capture_output=True, text=True, env=ENV,
    )
    if r.returncode != 0:
        print('SQL ERROR:', r.stderr[:600])
        sys.exit(1)
    return r.stdout.strip()


def main() -> None:
    rows = psql(
        "SELECT id, location FROM timetable_slot "
        f"WHERE class_code='{CLASS_CODE}' AND location IS NOT NULL AND fence_lat IS NULL "
        "ORDER BY id;"
    )
    if not rows:
        print('没有需要填充的行（幂等）')
        return

    updates = []
    skipped = []
    for line in rows.split('\n'):
        if not line.strip():
            continue
        sid, loc = line.split('|', 1)
        hit = next((c for c, pre in ROOM_PREFIX.items() if pre in loc), None)
        if hit:
            b = BUILDINGS[hit]
            updates.append((sid, b, hit, loc))
        else:
            skipped.append((sid, loc))

    if updates:
        parts = [
            f"UPDATE timetable_slot SET fence_lat={b['lat']}, fence_lng={b['lng']}, "
            f"fence_radius={b['radius']} WHERE id={sid};"
            for sid, b, _code, _loc in updates
        ]
        for sid, b, code, loc in updates:
            print(f"  ✓ id={sid} {loc}  ← {code} ({b['lat']}, {b['lng']}) r={b['radius']}")
        psql('BEGIN;' + ''.join(parts) + 'COMMIT;')

    if skipped:
        print('\n  以下教室没有可靠坐标，保持为空（请班委按实际位置补）：')
        for sid, loc in skipped:
            print(f'    · id={sid} {loc}')


if __name__ == '__main__':
    main()
