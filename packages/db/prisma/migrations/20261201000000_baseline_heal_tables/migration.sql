-- ============================================================================
-- Baseline heal（前置）：补回只存在于生产库、从未进入迁移历史的表
--
-- 背景：生产库最初由 `prisma db push` 创建，这三张表之后被手工建过/补过，
-- 后续迁移却直接 ALTER/引用它们：
--   · 20261208090000 ALTER platform_login_device
--   · 20261209160000 ALTER/CREATE INDEX 引用 file_acl、platform_login_device
-- 空库按迁移重建时会在这些位置失败。
--
-- 这里创建的是「当时」的形状，后面的迁移继续演进到当前 schema：
--   · platform_login_device 先不带 client_kind（由 20261208090000 加上）
--   · 三张表时间列先按 (6) 建（由 20261209160000 统一为 (3)）
--   · file_acl.path 先按 440 建（由 20261209160000 扩到 512）
-- 全部幂等：生产上表已存在时是 no-op。本文件排序在 init 之前。
-- ============================================================================

CREATE TABLE IF NOT EXISTS "platform_login_device" (
    "id"         BIGSERIAL    NOT NULL,
    "device_id"  VARCHAR(64)  NOT NULL,
    "device_key" VARCHAR(64)  NOT NULL,
    "person_sno" VARCHAR(32)  NOT NULL,
    "ip"         VARCHAR(64),
    "ua"         VARCHAR(255),
    "logged_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_login_device_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "platform_login_device_device_id_logged_at_idx"
  ON "platform_login_device"("device_id", "logged_at");
CREATE INDEX IF NOT EXISTS "platform_login_device_device_key_logged_at_idx"
  ON "platform_login_device"("device_key", "logged_at");
CREATE INDEX IF NOT EXISTS "platform_login_device_person_sno_logged_at_idx"
  ON "platform_login_device"("person_sno", "logged_at");

CREATE TABLE IF NOT EXISTS "platform_device_profile" (
    "device_id"    VARCHAR(64) NOT NULL,
    "device_key"   VARCHAR(64) NOT NULL,
    "person_sno"   VARCHAR(32),
    "profile"      JSONB       NOT NULL,
    "first_seen"   TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen"    TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "report_count" INTEGER     NOT NULL DEFAULT 1,

    CONSTRAINT "platform_device_profile_pkey" PRIMARY KEY ("device_id")
);

CREATE INDEX IF NOT EXISTS "platform_device_profile_device_key_idx"
  ON "platform_device_profile"("device_key");
CREATE INDEX IF NOT EXISTS "platform_device_profile_person_sno_idx"
  ON "platform_device_profile"("person_sno");

CREATE TABLE IF NOT EXISTS "file_acl" (
    "id"         BIGSERIAL   NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "space"      VARCHAR(16) NOT NULL,
    "path"       VARCHAR(440) NOT NULL,
    "mode"       VARCHAR(16) NOT NULL,
    "updated_by" VARCHAR(32) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "file_acl_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "file_acl_class_code_space_path_key"
  ON "file_acl"("class_code", "space", "path");
