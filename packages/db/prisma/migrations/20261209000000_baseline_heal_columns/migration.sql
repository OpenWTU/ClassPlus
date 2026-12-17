-- ============================================================================
-- Baseline heal（列）：这些列在 schema 里存在、生产库由 db push 补过，
-- 但迁移历史里从未创建过。
--
-- 必须在 20261209160000_integrity_constraints 之前执行：该迁移对
-- score_leave.activity_id 建了部分唯一索引并清理重复，缺列会直接失败。
-- 全部幂等。
-- ============================================================================

ALTER TABLE "score_leave"
  ADD COLUMN IF NOT EXISTS "activity_id" BIGINT;

ALTER TABLE "timetable_slot"
  ADD COLUMN IF NOT EXISTS "fence_lat" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "fence_lng" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "fence_radius" INTEGER;

ALTER TABLE "file_object"
  ADD COLUMN IF NOT EXISTS "storage_kind" VARCHAR(16) NOT NULL DEFAULT 'local',
  ADD COLUMN IF NOT EXISTS "wopan_path" VARCHAR(512);

-- location 签到方式早已进入 schema 与业务代码，但历史里只加过 reverse_qr。
ALTER TYPE "CheckinMethod" ADD VALUE IF NOT EXISTS 'location';
