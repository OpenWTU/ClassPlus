-- 推送底座：在既有设备表上补齐原生令牌与失败计数
--
-- 这张表早就有 push_endpoint / push_p256dh / push_auth 三列，但**从来没有代码写过**。
-- 不是新建表，而是把已有的半成品接上：
--   · Web / iOS PWA → 用 endpoint 三件套（浏览器自己加密）
--   · Android / 鸿蒙 → 用一个 device token（厂商自己加密）
-- 两组字段并存，因为通道语义不同，硬塞进一组会让代码到处 if。
ALTER TABLE "platform_app_device"
    ADD COLUMN IF NOT EXISTS "push_token" VARCHAR(512),
    ADD COLUMN IF NOT EXISTS "push_fail_count" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "push_bound_at" TIMESTAMPTZ(3);

-- 查「这个人有哪些可推设备」是最热的一次查询
CREATE INDEX IF NOT EXISTS "ix_app_device_person_push"
    ON "platform_app_device" ("person_sno")
    WHERE "push_token" IS NOT NULL OR "push_endpoint" IS NOT NULL;
