-- refresh 轮换链家族与吊销原因：重放检测只吊销同一条链，不再把同一人所有登录
-- （密码登录 / 统一登录 / 其它设备）一起踢下线。
ALTER TABLE "platform_session" ADD COLUMN IF NOT EXISTS "family_id" VARCHAR(64);
ALTER TABLE "platform_session" ADD COLUMN IF NOT EXISTS "revoked_reason" VARCHAR(24);
CREATE INDEX IF NOT EXISTS "platform_session_family_id_idx" ON "platform_session"("family_id");
