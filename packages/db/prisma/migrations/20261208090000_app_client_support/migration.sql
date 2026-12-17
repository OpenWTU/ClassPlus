-- ============================================================================
-- App 客户端支撑（docs/mobile/03-platform.md §10）
--
-- 时间列一律用 TIMESTAMPTZ(3)：本库在 2026-12-06 做过 timestamp → timestamptz
-- 的全量迁移（见 infra/scripts/maintenance/migrate-timestamp-to-timestamptz.sql），
-- 新表必须跟上，否则又会出「写进去是本地时间、读出来差 8 小时」那类问题。
-- ============================================================================

-- ---------------------------------------------------------------- 风控：客户端种类
-- 手机 App 与同机浏览器算出的 device_key 相同但 device_id 不同。
-- App 登录一次就把该 key 的 device_id 数量撑到 ≥2，
-- 于是 guardDeviceSwitching 里「owners.length === 1 才算同机换浏览器」那条
-- 对该机永久失效。加这一列后两条规则各自只在自己同类里比对。
ALTER TABLE "platform_login_device"
  ADD COLUMN "client_kind" VARCHAR(8) NOT NULL DEFAULT 'web';

CREATE INDEX "platform_login_device_client_kind_device_key_logged_at_idx"
  ON "platform_login_device"("client_kind", "device_key", "logged_at");

-- ---------------------------------------------------------------- 设备注册表
CREATE TABLE "platform_app_device" (
    "id"             BIGSERIAL    NOT NULL,
    "device_id"      VARCHAR(64)  NOT NULL,
    "platform"       VARCHAR(16)  NOT NULL,
    "person_sno"     VARCHAR(32)  NOT NULL,
    "last_notice_id" BIGINT       NOT NULL DEFAULT 0,
    "app_version_code" INTEGER    NOT NULL DEFAULT 0,
    "push_endpoint"  TEXT,
    "push_p256dh"    VARCHAR(255),
    "push_auth"      VARCHAR(255),
    "last_seen_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"     TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "platform_app_device_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "platform_app_device_device_id_key"
  ON "platform_app_device"("device_id");
CREATE INDEX "platform_app_device_person_sno_idx"
  ON "platform_app_device"("person_sno");

-- ---------------------------------------------------------------- 版本清单
CREATE TABLE "platform_app_release" (
    "id"                        BIGSERIAL    NOT NULL,
    "platform"                  VARCHAR(16)  NOT NULL DEFAULT 'android',
    "version_code"              INTEGER      NOT NULL,
    "version_name"              VARCHAR(32)  NOT NULL,
    "apk_url"                   VARCHAR(255) NOT NULL,
    "size_bytes"                BIGINT       NOT NULL,
    "sha256"                    VARCHAR(64)  NOT NULL,
    "cert_sha256"               VARCHAR(128) NOT NULL,
    "changelog"                 TEXT,
    "force"                     BOOLEAN      NOT NULL DEFAULT false,
    "min_supported_version_code" INTEGER     NOT NULL DEFAULT 0,
    "rollout_percent"           INTEGER      NOT NULL DEFAULT 100,
    "revoked_at"                TIMESTAMPTZ(3),
    "published_at"              TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at"                TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_app_release_pkey" PRIMARY KEY ("id")
);

-- 同一个 platform + versionCode 只能有一条：重发同版号应当 UPDATE 而不是插新行
CREATE UNIQUE INDEX "platform_app_release_platform_version_code_key"
  ON "platform_app_release"("platform", "version_code");
CREATE INDEX "platform_app_release_platform_published_at_idx"
  ON "platform_app_release"("platform", "published_at");

-- ---------------------------------------------------------------- App 日志
CREATE TABLE "platform_app_log" (
    "id"               BIGSERIAL    NOT NULL,
    "kind"             VARCHAR(32)  NOT NULL,
    "person_sno"       VARCHAR(32),
    "device_id"        VARCHAR(64),
    "app_version_code" INTEGER      NOT NULL DEFAULT 0,
    "host_kind"        VARCHAR(24),
    "message"          VARCHAR(500) NOT NULL,
    "detail"           JSONB,
    "created_at"       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_app_log_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "platform_app_log_kind_created_at_idx"
  ON "platform_app_log"("kind", "created_at");
CREATE INDEX "platform_app_log_created_at_idx"
  ON "platform_app_log"("created_at");

-- ---------------------------------------------------------------- 通知增量查询索引
-- GET /notices/pending?since= 的形状是 classCode IN (...) AND id > since AND 各种过滤。
-- 现有 (class_code, status, pinned, published_at) 对这个形状不理想（published_at 排在最后）。
CREATE INDEX "notice_notice_class_code_id_idx"
  ON "notice_notice"("class_code", "id");
