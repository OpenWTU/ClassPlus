-- ============================================================================
-- 迁移链时间列收口：与 2026-12-06 生产执行的
-- infra/scripts/maintenance/migrate-timestamp-to-timestamptz.sql 同口径。
--
-- init / notice / timetable 等早期迁移仍按 TIMESTAMP(3) 建列，而当前 schema
-- 全部是 TIMESTAMPTZ(3)。生产库已由维护脚本转换过（本迁移在生产上是 no-op）；
-- 按迁移重建的空库靠这里补齐，避免「写进去是本地时间、读出来差 8 小时」。
-- 存量无时区值按 UTC 解释（与维护脚本一致）。
-- ============================================================================

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT table_name, column_name, datetime_precision
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND data_type = 'timestamp without time zone'
    ORDER BY table_name, column_name
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ(%s) USING %I AT TIME ZONE ''UTC''',
      r.table_name,
      r.column_name,
      COALESCE(r.datetime_precision, 3),
      r.column_name
    );
  END LOOP;
END $$;
