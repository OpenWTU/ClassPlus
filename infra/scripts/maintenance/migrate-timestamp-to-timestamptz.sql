\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN
    SELECT table_name, column_name, datetime_precision
    FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'
    ORDER BY table_name, column_name
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN %I TYPE timestamptz(%s) USING %I AT TIME ZONE ''UTC''',
      r.table_name, r.column_name, r.datetime_precision, r.column_name
    );
    n := n + 1;
  END LOOP;
  RAISE NOTICE '已转换 % 个列', n;
END $$;

COMMIT;

\echo ''
\echo '=== 验证：剩余 timestamp 数量（应为 0）==='
SELECT count(*) AS 剩余 FROM information_schema.columns
WHERE table_schema='public' AND data_type='timestamp without time zone';

\echo '=== 验证：timestamptz 数量 ==='
SELECT count(*) AS 已转换 FROM information_schema.columns
WHERE table_schema='public' AND data_type='timestamp with time zone';
