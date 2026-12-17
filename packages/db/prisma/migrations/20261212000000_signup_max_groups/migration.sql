-- 报名：活动级「每人最多报 N 个组别」
--
-- 旧报名站字段是 `events.max_groups_per_user`（默认 2），迁移时漏掉了。
-- 没有它，「一个人把所有组别都报掉」既拦不住也提示不了。
--
-- 默认 2 与旧站一致；0 = 不限制（保留给将来的「随便报」场景）。
ALTER TABLE "activity_activity"
    ADD COLUMN IF NOT EXISTS "signup_max_groups" INTEGER NOT NULL DEFAULT 2;
