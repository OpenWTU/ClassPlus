-- ============================================================================
-- 数据完整性与安全约束（2026-12-09 安全审查）
--
-- 全部幂等（IF NOT EXISTS / DO 块），生产上重复执行安全。
-- ============================================================================

-- ---------------------------------------------------------------------------
-- ① 枚举语义列加 CHECK —— 其中 direction 直接参与唯一键，最要命
--
-- `checkin_record.direction` 是 `VARCHAR(8)` 自由字符串，而唯一约束是
-- `(activity_id, person_sno, direction)`。PG 里 'in' / 'IN' / 'in ' 是三个
-- 不同的值 → **同一人同一活动能签出多条"签到"**，唯一约束形同虚设。
-- 而 statsOf 用 `direction !== 'in'` 过滤，大写 'IN' 会被当成签退：
-- 那次签到不计入考勤、但记录仍在库里。
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'checkin_record_direction_check') THEN
    ALTER TABLE "checkin_record"
      ADD CONSTRAINT "checkin_record_direction_check" CHECK ("direction" IN ('in','out'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'checkin_presence_window_kind_check') THEN
    ALTER TABLE "checkin_presence"
      ADD CONSTRAINT "checkin_presence_window_kind_check" CHECK ("window_kind" IN ('in','out'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'checkin_env_sample_window_kind_check') THEN
    ALTER TABLE "checkin_env_sample"
      ADD CONSTRAINT "checkin_env_sample_window_kind_check" CHECK ("window_kind" IN ('in','out'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'login_device_client_kind_check') THEN
    ALTER TABLE "platform_login_device"
      ADD CONSTRAINT "login_device_client_kind_check" CHECK ("client_kind" IN ('web','app'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_provider_check') THEN
    ALTER TABLE "identity_account"
      ADD CONSTRAINT "account_provider_check" CHECK ("provider" IN ('local','casdoor','passkey'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'file_object_space_check') THEN
    ALTER TABLE "file_object"
      ADD CONSTRAINT "file_object_space_check" CHECK ("space" IN ('admin','public','personal'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'file_acl_mode_check') THEN
    ALTER TABLE "file_acl"
      ADD CONSTRAINT "file_acl_mode_check" CHECK ("mode" IN ('open','readonly','files-only','officer-only'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notice_status_check') THEN
    ALTER TABLE "notice_notice"
      ADD CONSTRAINT "notice_status_check" CHECK ("status" IN ('draft','published','archived'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'todo_status_check') THEN
    ALTER TABLE "todo_task"
      ADD CONSTRAINT "todo_status_check" CHECK ("status" IN ('open','done','cancelled'));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- ② 数值范围 —— 越界会让业务判定反转
--
-- confidence 越界 → "检测到你在教室"的 >=70 判定恒真/恒假
-- rollout_percent 越界 → 灰度按 crc32%100 < N 判断，200 等于全量
-- used_count > max_uses → 大屏码永久失效（usedCount < maxUses 再也命中不了）
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'score_entry_delta_range') THEN
    ALTER TABLE "score_entry"
      ADD CONSTRAINT "score_entry_delta_range" CHECK ("delta" BETWEEN -1000 AND 1000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'presence_confidence_range') THEN
    ALTER TABLE "checkin_presence"
      ADD CONSTRAINT "presence_confidence_range" CHECK ("confidence" BETWEEN 0 AND 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'env_sample_consistency_range') THEN
    ALTER TABLE "checkin_env_sample"
      ADD CONSTRAINT "env_sample_consistency_range"
      CHECK ("consistency" IS NULL OR "consistency" BETWEEN 0 AND 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_release_rollout_range') THEN
    ALTER TABLE "platform_app_release"
      ADD CONSTRAINT "app_release_rollout_range" CHECK ("rollout_percent" BETWEEN 0 AND 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'challenge_used_within_max') THEN
    ALTER TABLE "checkin_challenge"
      ADD CONSTRAINT "challenge_used_within_max"
      CHECK ("used_count" >= 0 AND "used_count" <= "max_uses");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'file_object_size_nonneg') THEN
    ALTER TABLE "file_object"
      ADD CONSTRAINT "file_object_size_nonneg" CHECK ("size" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'signup_group_capacity_check') THEN
    ALTER TABLE "signup_group"
      ADD CONSTRAINT "signup_group_capacity_check" CHECK ("capacity" >= 0);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- ③ 请假：防止并发插入两条同一活动的未了结单
--
-- 原来是「先 findFirst 再 create」，中间没有锁也没有约束。
-- 班委批量请假（snos × activityIds 双循环）时双击、或两个班委同时操作
-- 就会出两条 approved 单指向同一个 activityId。
-- 用部分唯一索引：只约束未了结的，已取消/驳回的允许历史留存。
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE indexname = 'score_leave_live_unique'
  ) THEN
    -- 先清理可能已存在的重复（保留最早一条），否则建索引会失败
    DELETE FROM "score_leave" a
    USING "score_leave" b
    WHERE a."id" > b."id"
      AND a."person_sno" = b."person_sno"
      AND a."activity_id" = b."activity_id"
      AND a."activity_id" IS NOT NULL
      AND a."status" IN ('pending','officer_approved','approved')
      AND b."status" IN ('pending','officer_approved','approved');

    CREATE UNIQUE INDEX "score_leave_live_unique"
      ON "score_leave"("person_sno","activity_id")
      WHERE "activity_id" IS NOT NULL
        AND "status" IN ('pending','officer_approved','approved');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- ④ 缺的索引：清理扫描与积分榜
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS "platform_session_expires_at_idx"
  ON "platform_session"("expires_at");

CREATE INDEX IF NOT EXISTS "checkin_challenge_expires_at_idx"
  ON "checkin_challenge"("expires_at");

-- 积分榜 groupBy(personSno) where(classCode, voidedBy) —— 现有索引都服务不了
CREATE INDEX IF NOT EXISTS "score_entry_class_code_person_sno_voided_idx"
  ON "score_entry"("class_code","person_sno","voided_by");

-- checkin_record 的实际查询是 (activityId, direction, reviewStatus)，
-- 原 (activity_id, status) 里的 status 从不参与 where
CREATE INDEX IF NOT EXISTS "checkin_record_activity_id_direction_review_status_idx"
  ON "checkin_record"("activity_id","direction","review_status");

-- ---------------------------------------------------------------------------
-- ⑤ 冗余索引清理（自身唯一索引的前缀）
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS "checkin_challenge_use_challenge_id_idx";

-- ---------------------------------------------------------------------------
-- ⑥ 路径列长度统一：file_acl 440 会让 441–512 的文件夹设不了权限
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'file_acl' AND column_name = 'path'
      AND character_maximum_length = 440
  ) THEN
    ALTER TABLE "file_acl" ALTER COLUMN "path" TYPE VARCHAR(512);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- ⑦ timestamptz 精度统一：三处 (6) 是唯一的例外
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'platform_login_device' AND column_name = 'logged_at'
      AND datetime_precision = 6
  ) THEN
    ALTER TABLE "platform_login_device" ALTER COLUMN "logged_at" TYPE TIMESTAMPTZ(3);
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'platform_device_profile' AND column_name = 'first_seen'
      AND datetime_precision = 6
  ) THEN
    ALTER TABLE "platform_device_profile"
      ALTER COLUMN "first_seen" TYPE TIMESTAMPTZ(3),
      ALTER COLUMN "last_seen"  TYPE TIMESTAMPTZ(3);
  END IF;
END $$;
