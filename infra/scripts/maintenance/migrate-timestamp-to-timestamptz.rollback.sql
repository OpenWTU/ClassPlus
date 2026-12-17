-- 回滚：timestamptz → timestamp（按东八区落地为本地墙钟时间）
-- 仅在「查库显示不方便」想退回时使用；退回后 Prisma 仍按 UTC 解释，语义不变。
\set ON_ERROR_STOP on
BEGIN;
DO $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN
    SELECT table_name, column_name, datetime_precision
    FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type = 'timestamp with time zone'
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN %I TYPE timestamp(%s) USING %I AT TIME ZONE ''Asia/Shanghai''',
      r.table_name, r.column_name, r.datetime_precision, r.column_name
    );
    n := n + 1;
  END LOOP;
  RAISE NOTICE '已回滚 % 个列', n;
END $$;
COMMIT;
