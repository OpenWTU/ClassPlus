-- ============================================================================
-- 到场证据（presence）—— 用于辅助签到/签退判定与申诉复核
--
-- 只存**聚合摘要**，不存原始扫描样本：
--   一次窗口 30 分钟 × 30 秒/采样 × 20 个 AP × 31 人 = 5.5 万行/节课，
--   原始样本表一个月就会失控。聚合后一节课 31 行。
-- ============================================================================

CREATE TABLE "checkin_presence" (
    "id"            BIGSERIAL      NOT NULL,
    "activity_id"   BIGINT         NOT NULL,
    "person_sno"    VARCHAR(32)    NOT NULL,
    "window_kind"   VARCHAR(8)     NOT NULL DEFAULT 'in',

    "first_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at"  TIMESTAMPTZ(3) NOT NULL,
    "sample_count"  INTEGER        NOT NULL DEFAULT 0,

    "wifi_hits"     INTEGER        NOT NULL DEFAULT 0,
    "wifi_total"    INTEGER        NOT NULL DEFAULT 0,
    "wifi_matched"  JSONB,

    "ble_hits"      INTEGER        NOT NULL DEFAULT 0,
    "ble_best_rssi" INTEGER,

    "best_dist_m"   INTEGER,
    "gps_count"     INTEGER        NOT NULL DEFAULT 0,

    "confidence"    INTEGER        NOT NULL DEFAULT 0,
    "signals"       JSONB,

    "device_id"     VARCHAR(64),
    "updated_at"    TIMESTAMPTZ(3) NOT NULL,
    "created_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkin_presence_pkey" PRIMARY KEY ("id")
);

-- 同一个人在同一活动同一方向上只保留一行（客户端可反复上报，服务端 upsert）
CREATE UNIQUE INDEX "checkin_presence_activity_id_person_sno_window_kind_key"
  ON "checkin_presence"("activity_id", "person_sno", "window_kind");

-- 班委看"谁到了"：按活动 + 方向 + 置信度
CREATE INDEX "checkin_presence_activity_id_window_kind_confidence_idx"
  ON "checkin_presence"("activity_id", "window_kind", "confidence");

ALTER TABLE "checkin_presence"
  ADD CONSTRAINT "checkin_presence_activity_id_fkey"
  FOREIGN KEY ("activity_id") REFERENCES "activity_activity"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
