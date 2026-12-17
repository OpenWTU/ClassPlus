-- ============================================================================
-- 签到瞬间的环境指纹（静默采集，用于事后反推教室特征）
--
-- ## 为什么需要这张表
--
-- 之前的到场判定依赖"预先配置教室 BSSID / BLE 信标"，而这两项一直是空的
-- （没有任何活动配过），所以置信度永远上不去。
--
-- 换个方向：不预设，先采集。同一场活动里所有签到者都在同一个房间，
-- 他们看到的 WiFi / BLE 环境天然高度重合 —— 事后统计这个重合，
-- 就能反推出"这个房间长什么样"，再用它去衡量每个个体的可信度。
--
-- ## 隐私边界（重要）
--
-- `wifi` / `ble` 里存的是 **sha256(按活动派生的盐 + MAC) 截断**，不是原始地址。
--   · 同活动内可比  → 够算同场共识
--   · 跨活动不可比  → 拼不出个人轨迹
-- 原始 BSSID 是强位置标识（可反查地理、可跨时间追踪），所以不落库。
--
-- ## 为什么只存"打卡那一瞬间"
--
-- 不做连续采集。一次签到抓一次快照即可判断"你和同场的人是否在同一处"，
-- 而不构成移动轨迹。
-- ============================================================================

CREATE TABLE "checkin_env_sample" (
    "id"           BIGSERIAL      NOT NULL,
    "activity_id"  BIGINT         NOT NULL,
    "person_sno"   VARCHAR(32)    NOT NULL,
    "window_kind"  VARCHAR(8)     NOT NULL DEFAULT 'in',

    "captured_at"  TIMESTAMPTZ(3) NOT NULL,
    "device_id"    VARCHAR(64)    NOT NULL DEFAULT '',

    -- [{b:"<加盐哈希>", r:-52}, ...]，按 RSSI 降序，最多 16 / 8 条
    "wifi"         JSONB          NOT NULL DEFAULT '[]'::jsonb,
    "ble"          JSONB          NOT NULL DEFAULT '[]'::jsonb,
    -- {lat,lng,acc} 或 null
    "gps"          JSONB,

    -- 采集端算法版本，改算法后可区分数据
    "v"            INTEGER        NOT NULL DEFAULT 1,

    -- 事后共识判定的结果；null = 还没算
    "consistency"  INTEGER,
    "judged_at"    TIMESTAMPTZ(3),

    "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkin_env_sample_pkey" PRIMARY KEY ("id")
);

-- 同一个人同一场活动同一方向只留一条（重复打卡取最新）
CREATE UNIQUE INDEX "checkin_env_sample_activity_id_person_sno_window_kind_key"
    ON "checkin_env_sample" ("activity_id", "person_sno", "window_kind");

-- 共识判定要按活动批量扫
CREATE INDEX "checkin_env_sample_activity_id_window_kind_idx"
    ON "checkin_env_sample" ("activity_id", "window_kind");

CREATE INDEX "checkin_env_sample_person_sno_idx"
    ON "checkin_env_sample" ("person_sno");

ALTER TABLE "checkin_env_sample"
    ADD CONSTRAINT "checkin_env_sample_activity_id_fkey"
    FOREIGN KEY ("activity_id") REFERENCES "activity_activity" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
