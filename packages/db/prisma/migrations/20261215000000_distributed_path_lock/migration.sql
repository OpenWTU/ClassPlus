-- 多实例文件路径锁：database lease（进程崩溃后租约到期自动失效）
CREATE TABLE IF NOT EXISTS "file_path_lock" (
  "lock_key" TEXT NOT NULL,
  "owner" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "file_path_lock_pkey" PRIMARY KEY ("lock_key")
);

CREATE INDEX IF NOT EXISTS "file_path_lock_expires_at_idx" ON "file_path_lock"("expires_at");
