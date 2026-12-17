-- 签到/签退到点提醒的"已推时刻"标记（每场活动每类只推一次）
-- 幂等：生产库已有列时 no-op
ALTER TABLE "activity_activity"
  ADD COLUMN IF NOT EXISTS "checkin_reminded_at" TIMESTAMPTZ(3);

ALTER TABLE "activity_activity"
  ADD COLUMN IF NOT EXISTS "checkout_reminded_at" TIMESTAMPTZ(3);
