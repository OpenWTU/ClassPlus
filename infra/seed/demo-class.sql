-- ============================================================================
-- ClassPlus 本地演示地基：演示年级 → 演示班级 + 管理员账号 demo_admin
--
-- 用途：本地起库后执行一次，让 seed.ts（演示活动）有班级和账号可挂。
-- 幂等：可重复执行，只更新口令/角色，不会重复插入。
-- 演示口令：123456（仅用于本地体验，切勿用于任何公开环境）
--
-- 用法：psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f infra/seed/demo-class.sql
-- ============================================================================
DO $$
DECLARE
  v_grade_id  bigint;
  v_class_id  bigint;
  v_person_id bigint;
BEGIN
  -- ---------- 年级（顶级节点，无父级） ----------
  SELECT id INTO v_grade_id FROM identity_org_unit WHERE code = 'DEMOG';
  IF v_grade_id IS NULL THEN
    INSERT INTO identity_org_unit (parent_id, type, code, name, path, term, sort_order, status)
    VALUES (NULL, 'grade', 'DEMOG', '演示年级', '', NULL, 900, 'active')
    RETURNING id INTO v_grade_id;
    UPDATE identity_org_unit SET path = v_grade_id::text WHERE id = v_grade_id;
  END IF;

  -- ---------- 班级 ----------
  SELECT id INTO v_class_id FROM identity_org_unit WHERE code = 'DEMO01';
  IF v_class_id IS NULL THEN
    INSERT INTO identity_org_unit (parent_id, type, code, name, path, term, sort_order, status)
    VALUES (v_grade_id, 'class', 'DEMO01', '演示班级', '', NULL, 900, 'active')
    RETURNING id INTO v_class_id;
    UPDATE identity_org_unit SET path = v_grade_id || '/' || v_class_id WHERE id = v_class_id;
  END IF;

  -- ---------- 管理员账号 ----------
  SELECT id INTO v_person_id FROM identity_person WHERE sno = 'demo_admin';
  IF v_person_id IS NULL THEN
    INSERT INTO identity_person (sno, name, gender, status, updated_at)
    VALUES ('demo_admin', '演示管理员', 'unknown', 'active', now())
    RETURNING id INTO v_person_id;
  END IF;

  -- provider=local，subject=登录名；scrypt 哈希对应口令 123456
  INSERT INTO identity_account (person_id, provider, subject, password_hash, must_change_password)
  VALUES (v_person_id, 'local', 'demo_admin', 'scrypt$16384$14c55c8f36c65c89d84ba59e2a76f1fd$d0ac9959d63637ef44ff479b52f3b4c18d4f10dcbd57f7e13aaecac7db675f3d', false)
  ON CONFLICT (provider, subject) DO UPDATE
    SET password_hash = EXCLUDED.password_hash,
        must_change_password = false,
        disabled_at = NULL;

  -- ---------- 班级管理员（admin） ----------
  INSERT INTO identity_membership (person_id, org_unit_id, role, duty, status, granted_by)
  VALUES (v_person_id, v_class_id, 'admin', 'class-monitor', 'active', 'manual')
  ON CONFLICT (person_id, org_unit_id) DO UPDATE
    SET role = 'admin', duty = 'class-monitor', status = 'active';

  RAISE NOTICE '演示数据就绪：年级 id=% 班级 id=% 管理员 id=%', v_grade_id, v_class_id, v_person_id;
END $$;

-- ---------- 学期起点（课表教学周起点；不配也不报错，但课表 week 为空） ----------
INSERT INTO platform_app_meta (key, value, updated_at)
VALUES ('timetable:term:DEMO01', '{"startDate": "2026-09-07"}'::jsonb, now())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
