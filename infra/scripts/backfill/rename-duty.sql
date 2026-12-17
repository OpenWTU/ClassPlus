-- 职务标识重命名为规范英文名（2026-12-06 一次性数据迁移）
--
-- 命名规范：kebab-case 全小写、不用缩写、语义完整
--   「委员」统一 -commissary 后缀；班长 / 团支书用标准称谓
--
--   monitor       → class-monitor
--   league        → league-secretary
--   secretary     → league-secretary
--   study         → study-commissary
--   psych         → psychology-commissary
--   publicity     → publicity-commissary
--   arts-sports   → arts-sports-commissary
--   sports / art  → arts-sports-commissary
--   organize      → organization-commissary
--   life          → life-commissary
--   labor         → labor-commissary
--
-- 备份表 _duty_backup_20261206 保留迁移前的原值，确认无误后可手动删除。
-- 前端 DUTY_ALIAS 仍兜底旧值，即使有遗漏也能正确显示。

BEGIN;

-- 备份当前值
CREATE TABLE IF NOT EXISTS _duty_backup_20261206 AS
  SELECT person_id, duty FROM identity_membership WHERE duty IS NOT NULL AND duty <> '';

UPDATE identity_membership SET duty = CASE duty
    WHEN 'monitor'      THEN 'class-monitor'
    WHEN 'league'       THEN 'league-secretary'
    WHEN 'secretary'    THEN 'league-secretary'
    WHEN 'study'        THEN 'study-commissary'
    WHEN 'psych'        THEN 'psychology-commissary'
    WHEN 'publicity'    THEN 'publicity-commissary'
    WHEN 'arts-sports'  THEN 'arts-sports-commissary'
    WHEN 'art-sports'   THEN 'arts-sports-commissary'
    WHEN 'sports'       THEN 'arts-sports-commissary'
    WHEN 'art'          THEN 'arts-sports-commissary'
    WHEN 'organize'     THEN 'organization-commissary'
    WHEN 'life'         THEN 'life-commissary'
    WHEN 'labor'        THEN 'labor-commissary'
    ELSE duty
  END
WHERE duty IN ('monitor','league','secretary','study','psych','publicity',
               'arts-sports','art-sports','sports','art','organize','life','labor');

COMMIT;
