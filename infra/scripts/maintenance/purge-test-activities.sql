-- 彻底删除测试活动（2026-12-06）
--
-- ⚠️ 为什么需要这个脚本：
--   `DELETE /activities/:id` 是**软删** —— 只把 status 置成 'cancelled'，
--   活动仍然出现在列表里（显示「已取消」）。测试脚本如果走这个接口清理，
--   列表就会残留一堆「AND测试-只扫码」之类的条目。
--
--   清理测试数据必须走 SQL 真删，并且按依赖顺序级联：
--     checkin_challenge_use → checkin_challenge → checkin_record
--     → checkin_risk_event → score_entry → score_meta → activity_activity
--
-- 用法：把要删的 id 填进 t_ids，然后 psql -f 执行。
-- 执行前先 SELECT 确认这些 id 确实是测试数据，别误删真实活动。

BEGIN;
CREATE TEMP TABLE t_ids(id bigint) ON COMMIT DROP;
INSERT INTO t_ids VALUES (146),(147),(148),(149),(150),(151);

-- 先备份受影响的行数（打印用）
SELECT 'checkin_record' AS tbl, count(*) FROM checkin_record WHERE activity_id IN (SELECT id FROM t_ids)
UNION ALL SELECT 'checkin_challenge', count(*) FROM checkin_challenge WHERE activity_id IN (SELECT id FROM t_ids)
UNION ALL SELECT 'checkin_challenge_use', count(*) FROM checkin_challenge_use
          WHERE challenge_id IN (SELECT id FROM checkin_challenge WHERE activity_id IN (SELECT id FROM t_ids))
UNION ALL SELECT 'score_entry', count(*) FROM score_entry WHERE activity_id IN (SELECT id FROM t_ids)
UNION ALL SELECT 'score_meta', count(*) FROM score_meta WHERE activity_id IN (SELECT id FROM t_ids)
UNION ALL SELECT 'checkin_risk_event', count(*) FROM checkin_risk_event WHERE activity_id IN (SELECT id FROM t_ids);

DELETE FROM checkin_challenge_use
 WHERE challenge_id IN (SELECT id FROM checkin_challenge WHERE activity_id IN (SELECT id FROM t_ids));
DELETE FROM checkin_challenge WHERE activity_id IN (SELECT id FROM t_ids);
DELETE FROM checkin_record   WHERE activity_id IN (SELECT id FROM t_ids);
DELETE FROM checkin_risk_event       WHERE activity_id IN (SELECT id FROM t_ids);
DELETE FROM score_entry      WHERE activity_id IN (SELECT id FROM t_ids);
DELETE FROM score_meta       WHERE activity_id IN (SELECT id FROM t_ids);
DELETE FROM activity_activity WHERE id IN (SELECT id FROM t_ids);
COMMIT;
