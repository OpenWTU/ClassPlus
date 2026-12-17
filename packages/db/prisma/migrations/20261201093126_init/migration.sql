-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('unknown', 'male', 'female', 'other');

-- CreateEnum
CREATE TYPE "PersonStatus" AS ENUM ('active', 'suspended', 'left');

-- CreateEnum
CREATE TYPE "OrgType" AS ENUM ('college', 'department', 'grade', 'class');

-- CreateEnum
CREATE TYPE "MemberRole" AS ENUM ('guest', 'member', 'officer', 'admin');

-- CreateEnum
CREATE TYPE "GrantRoleType" AS ENUM ('cross_class_admin', 'platform_admin', 'super_admin', 'site_admin', 'college_admin');

-- CreateEnum
CREATE TYPE "ScopeType" AS ENUM ('global', 'college', 'grade', 'class', 'site');

-- CreateEnum
CREATE TYPE "ActivityType" AS ENUM ('course', 'selfstudy', 'event');

-- CreateEnum
CREATE TYPE "ActivityStatus" AS ENUM ('draft', 'open', 'paused', 'closed', 'cancelled', 'archived');

-- CreateEnum
CREATE TYPE "CheckinStatus" AS ENUM ('present', 'late', 'early', 'absent', 'leave');

-- CreateEnum
CREATE TYPE "CheckinMethod" AS ENUM ('qr', 'passcode', 'manual', 'import');

-- CreateEnum
CREATE TYPE "SignupMode" AS ENUM ('M1', 'M2', 'M3', 'M4', 'M5');

-- CreateEnum
CREATE TYPE "RegistrationStatus" AS ENUM ('pending', 'confirmed', 'waitlist', 'rejected', 'cancelled');

-- CreateEnum
CREATE TYPE "LeaveStatus" AS ENUM ('pending', 'officer_approved', 'approved', 'rejected', 'cancelled');

-- CreateTable
CREATE TABLE "identity_person" (
    "id" BIGSERIAL NOT NULL,
    "sno" VARCHAR(32) NOT NULL,
    "name" VARCHAR(64) NOT NULL,
    "gender" "Gender" NOT NULL DEFAULT 'unknown',
    "phone" VARCHAR(20),
    "email" VARCHAR(128),
    "status" "PersonStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "identity_person_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity_account" (
    "id" BIGSERIAL NOT NULL,
    "person_id" BIGINT NOT NULL,
    "provider" VARCHAR(24) NOT NULL,
    "subject" VARCHAR(96) NOT NULL,
    "password_hash" VARCHAR(255),
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMP(3),
    "disabled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "identity_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity_person_extra" (
    "person_id" BIGINT NOT NULL,
    "k" VARCHAR(32) NOT NULL,
    "v" VARCHAR(255),

    CONSTRAINT "identity_person_extra_pkey" PRIMARY KEY ("person_id","k")
);

-- CreateTable
CREATE TABLE "identity_org_unit" (
    "id" BIGSERIAL NOT NULL,
    "parent_id" BIGINT,
    "type" "OrgType" NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(96) NOT NULL,
    "path" VARCHAR(255) NOT NULL,
    "term" VARCHAR(32),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "status" VARCHAR(16) NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "identity_org_unit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity_membership" (
    "id" BIGSERIAL NOT NULL,
    "person_id" BIGINT NOT NULL,
    "org_unit_id" BIGINT NOT NULL,
    "role" "MemberRole" NOT NULL DEFAULT 'member',
    "duty" VARCHAR(32),
    "effective_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effective_to" TIMESTAMP(3),
    "status" VARCHAR(16) NOT NULL DEFAULT 'active',
    "granted_by" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "identity_membership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identity_grant_role" (
    "id" BIGSERIAL NOT NULL,
    "person_id" BIGINT NOT NULL,
    "role" "GrantRoleType" NOT NULL,
    "scope_type" "ScopeType" NOT NULL,
    "scope_id" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMP(3),
    "granted_by" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "identity_grant_role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_session" (
    "id" BIGSERIAL NOT NULL,
    "account_id" BIGINT NOT NULL,
    "refresh_token_hash" VARCHAR(128) NOT NULL,
    "ua" VARCHAR(255),
    "ip" VARCHAR(64),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_audit_log" (
    "id" BIGSERIAL NOT NULL,
    "actor_sno" VARCHAR(32) NOT NULL,
    "action" VARCHAR(64) NOT NULL,
    "target_type" VARCHAR(32) NOT NULL,
    "target_id" VARCHAR(64) NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "ip" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_job_run" (
    "id" BIGSERIAL NOT NULL,
    "queue" VARCHAR(48) NOT NULL,
    "job_key" VARCHAR(96),
    "status" VARCHAR(16) NOT NULL,
    "payload" JSONB,
    "error" TEXT,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_job_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_app_meta" (
    "key" VARCHAR(64) NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_app_meta_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "activity_activity" (
    "id" BIGSERIAL NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "type" "ActivityType" NOT NULL DEFAULT 'event',
    "title" VARCHAR(128) NOT NULL,
    "description" TEXT,
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3) NOT NULL,
    "status" "ActivityStatus" NOT NULL DEFAULT 'draft',
    "policy" JSONB,
    "score_policy" JSONB,
    "created_by" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "activity_activity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkin_record" (
    "id" BIGSERIAL NOT NULL,
    "activity_id" BIGINT NOT NULL,
    "person_sno" VARCHAR(32) NOT NULL,
    "display_name" VARCHAR(64) NOT NULL,
    "status" "CheckinStatus" NOT NULL DEFAULT 'present',
    "direction" VARCHAR(8) NOT NULL DEFAULT 'in',
    "method" "CheckinMethod" NOT NULL DEFAULT 'qr',
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" VARCHAR(64),
    "device_hash" VARCHAR(64),
    "remark" VARCHAR(200),
    "operator_sno" VARCHAR(32),

    CONSTRAINT "checkin_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkin_challenge" (
    "id" BIGSERIAL NOT NULL,
    "activity_id" BIGINT NOT NULL,
    "token" VARCHAR(64) NOT NULL,
    "max_uses" INTEGER NOT NULL DEFAULT 1,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkin_challenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkin_device" (
    "id" BIGSERIAL NOT NULL,
    "person_sno" VARCHAR(32) NOT NULL,
    "device_hash" VARCHAR(64) NOT NULL,
    "ua" VARCHAR(255),
    "first_seen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkin_device_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkin_risk_event" (
    "id" BIGSERIAL NOT NULL,
    "activity_id" BIGINT,
    "person_sno" VARCHAR(32) NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "level" VARCHAR(16) NOT NULL DEFAULT 'warn',
    "detail" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkin_risk_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signup_group" (
    "id" BIGSERIAL NOT NULL,
    "activity_id" BIGINT NOT NULL,
    "name" VARCHAR(64) NOT NULL,
    "description" VARCHAR(255),
    "capacity" INTEGER NOT NULL,
    "mode" "SignupMode" NOT NULL DEFAULT 'M1',
    "per_user_limit" INTEGER NOT NULL DEFAULT 1,
    "allow_waitlist" BOOLEAN NOT NULL DEFAULT true,
    "mutex_key" VARCHAR(32) NOT NULL DEFAULT '',
    "extra_fields" JSONB,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signup_group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signup_registration" (
    "id" BIGSERIAL NOT NULL,
    "group_id" BIGINT NOT NULL,
    "person_sno" VARCHAR(32) NOT NULL,
    "person_name" VARCHAR(64) NOT NULL,
    "phone" VARCHAR(20),
    "remark" VARCHAR(255),
    "extra" JSONB,
    "status" "RegistrationStatus" NOT NULL DEFAULT 'confirmed',
    "wait_seq" INTEGER,
    "checked_in_at" TIMESTAMP(3),
    "reviewed_by" VARCHAR(32),
    "reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "signup_registration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "score_meta" (
    "id" BIGSERIAL NOT NULL,
    "activity_id" BIGINT NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "category" VARCHAR(16) NOT NULL DEFAULT 'course',
    "event_points" INTEGER NOT NULL DEFAULT 0,
    "score_enabled" BOOLEAN NOT NULL DEFAULT true,
    "count_absent" BOOLEAN NOT NULL DEFAULT true,
    "count_late" BOOLEAN NOT NULL DEFAULT true,
    "count_early" BOOLEAN NOT NULL DEFAULT true,
    "settled_at" TIMESTAMP(3),
    "settle_version" INTEGER NOT NULL DEFAULT 0,
    "settle_fingerprint" VARCHAR(64) NOT NULL DEFAULT '',
    "deleted_at" TIMESTAMP(3),
    "deleted_reason" VARCHAR(200),
    "updated_by" VARCHAR(32) NOT NULL DEFAULT '',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "score_meta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "score_entry" (
    "id" BIGSERIAL NOT NULL,
    "person_sno" VARCHAR(32) NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "delta" INTEGER NOT NULL,
    "category" VARCHAR(24) NOT NULL,
    "reason" VARCHAR(255) NOT NULL,
    "activity_id" BIGINT,
    "dedupe_key" VARCHAR(128),
    "voided_by" BIGINT,
    "created_by" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "score_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "score_leave" (
    "id" BIGSERIAL NOT NULL,
    "person_sno" VARCHAR(32) NOT NULL,
    "person_name" VARCHAR(64) NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "status" "LeaveStatus" NOT NULL DEFAULT 'pending',
    "officer_by" VARCHAR(32),
    "officer_at" TIMESTAMP(3),
    "officer_note" VARCHAR(255),
    "leader_by" VARCHAR(32),
    "leader_at" TIMESTAMP(3),
    "leader_note" VARCHAR(255),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "score_leave_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "file_object" (
    "id" BIGSERIAL NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "space" VARCHAR(16) NOT NULL,
    "path" VARCHAR(512) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "is_dir" BOOLEAN NOT NULL DEFAULT false,
    "size" BIGINT NOT NULL DEFAULT 0,
    "mime" VARCHAR(128),
    "sha256" VARCHAR(64),
    "owner_sno" VARCHAR(32) NOT NULL,
    "current_version" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "file_object_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "file_version" (
    "id" BIGSERIAL NOT NULL,
    "file_id" BIGINT NOT NULL,
    "version" INTEGER NOT NULL,
    "size" BIGINT NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "object_key" VARCHAR(512) NOT NULL,
    "created_by" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "file_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "file_lock" (
    "id" BIGSERIAL NOT NULL,
    "file_id" BIGINT NOT NULL,
    "holder_sno" VARCHAR(32) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "file_lock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "file_upload_session" (
    "id" BIGSERIAL NOT NULL,
    "upload_id" VARCHAR(64) NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "space" VARCHAR(16) NOT NULL,
    "path" VARCHAR(512) NOT NULL,
    "total_size" BIGINT NOT NULL,
    "chunk_size" INTEGER NOT NULL,
    "chunks" JSONB NOT NULL,
    "created_by" VARCHAR(32) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "file_upload_session_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "identity_person_sno_key" ON "identity_person"("sno");

-- CreateIndex
CREATE INDEX "identity_person_name_idx" ON "identity_person"("name");

-- CreateIndex
CREATE INDEX "identity_person_status_idx" ON "identity_person"("status");

-- CreateIndex
CREATE INDEX "identity_account_person_id_idx" ON "identity_account"("person_id");

-- CreateIndex
CREATE UNIQUE INDEX "identity_account_provider_subject_key" ON "identity_account"("provider", "subject");

-- CreateIndex
CREATE UNIQUE INDEX "identity_org_unit_code_key" ON "identity_org_unit"("code");

-- CreateIndex
CREATE INDEX "identity_org_unit_parent_id_idx" ON "identity_org_unit"("parent_id");

-- CreateIndex
CREATE INDEX "identity_org_unit_type_idx" ON "identity_org_unit"("type");

-- CreateIndex
CREATE INDEX "identity_membership_org_unit_id_role_idx" ON "identity_membership"("org_unit_id", "role");

-- CreateIndex
CREATE UNIQUE INDEX "identity_membership_person_id_org_unit_id_key" ON "identity_membership"("person_id", "org_unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "identity_grant_role_person_id_role_scope_id_key" ON "identity_grant_role"("person_id", "role", "scope_id");

-- CreateIndex
CREATE UNIQUE INDEX "platform_session_refresh_token_hash_key" ON "platform_session"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "platform_session_account_id_idx" ON "platform_session"("account_id");

-- CreateIndex
CREATE INDEX "platform_audit_log_target_type_target_id_created_at_idx" ON "platform_audit_log"("target_type", "target_id", "created_at");

-- CreateIndex
CREATE INDEX "platform_audit_log_actor_sno_created_at_idx" ON "platform_audit_log"("actor_sno", "created_at");

-- CreateIndex
CREATE INDEX "platform_job_run_queue_status_idx" ON "platform_job_run"("queue", "status");

-- CreateIndex
CREATE UNIQUE INDEX "activity_activity_code_key" ON "activity_activity"("code");

-- CreateIndex
CREATE INDEX "activity_activity_class_code_start_at_idx" ON "activity_activity"("class_code", "start_at");

-- CreateIndex
CREATE INDEX "activity_activity_status_idx" ON "activity_activity"("status");

-- CreateIndex
CREATE INDEX "checkin_record_activity_id_status_idx" ON "checkin_record"("activity_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "checkin_record_activity_id_person_sno_direction_key" ON "checkin_record"("activity_id", "person_sno", "direction");

-- CreateIndex
CREATE UNIQUE INDEX "checkin_challenge_token_key" ON "checkin_challenge"("token");

-- CreateIndex
CREATE INDEX "checkin_challenge_activity_id_idx" ON "checkin_challenge"("activity_id");

-- CreateIndex
CREATE INDEX "checkin_device_device_hash_idx" ON "checkin_device"("device_hash");

-- CreateIndex
CREATE UNIQUE INDEX "checkin_device_person_sno_device_hash_key" ON "checkin_device"("person_sno", "device_hash");

-- CreateIndex
CREATE INDEX "checkin_risk_event_activity_id_idx" ON "checkin_risk_event"("activity_id");

-- CreateIndex
CREATE INDEX "checkin_risk_event_person_sno_created_at_idx" ON "checkin_risk_event"("person_sno", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "signup_group_activity_id_name_key" ON "signup_group"("activity_id", "name");

-- CreateIndex
CREATE INDEX "signup_registration_group_id_status_wait_seq_idx" ON "signup_registration"("group_id", "status", "wait_seq");

-- CreateIndex
CREATE UNIQUE INDEX "signup_registration_group_id_person_sno_key" ON "signup_registration"("group_id", "person_sno");

-- CreateIndex
CREATE UNIQUE INDEX "score_meta_activity_id_key" ON "score_meta"("activity_id");

-- CreateIndex
CREATE UNIQUE INDEX "score_entry_dedupe_key_key" ON "score_entry"("dedupe_key");

-- CreateIndex
CREATE INDEX "score_entry_person_sno_created_at_idx" ON "score_entry"("person_sno", "created_at");

-- CreateIndex
CREATE INDEX "score_entry_class_code_category_idx" ON "score_entry"("class_code", "category");

-- CreateIndex
CREATE INDEX "score_entry_activity_id_idx" ON "score_entry"("activity_id");

-- CreateIndex
CREATE INDEX "score_leave_class_code_status_idx" ON "score_leave"("class_code", "status");

-- CreateIndex
CREATE INDEX "score_leave_person_sno_idx" ON "score_leave"("person_sno");

-- CreateIndex
CREATE INDEX "file_object_class_code_space_deleted_at_idx" ON "file_object"("class_code", "space", "deleted_at");

-- CreateIndex
CREATE UNIQUE INDEX "file_object_class_code_space_path_key" ON "file_object"("class_code", "space", "path");

-- CreateIndex
CREATE UNIQUE INDEX "file_version_file_id_version_key" ON "file_version"("file_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "file_lock_file_id_key" ON "file_lock"("file_id");

-- CreateIndex
CREATE UNIQUE INDEX "file_upload_session_upload_id_key" ON "file_upload_session"("upload_id");

-- CreateIndex
CREATE INDEX "file_upload_session_expires_at_idx" ON "file_upload_session"("expires_at");

-- AddForeignKey
ALTER TABLE "identity_account" ADD CONSTRAINT "identity_account_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "identity_person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity_person_extra" ADD CONSTRAINT "identity_person_extra_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "identity_person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity_membership" ADD CONSTRAINT "identity_membership_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "identity_person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity_membership" ADD CONSTRAINT "identity_membership_org_unit_id_fkey" FOREIGN KEY ("org_unit_id") REFERENCES "identity_org_unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identity_grant_role" ADD CONSTRAINT "identity_grant_role_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "identity_person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_session" ADD CONSTRAINT "platform_session_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "identity_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkin_record" ADD CONSTRAINT "checkin_record_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity_activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signup_group" ADD CONSTRAINT "signup_group_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity_activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signup_registration" ADD CONSTRAINT "signup_registration_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "signup_group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "score_meta" ADD CONSTRAINT "score_meta_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "activity_activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_version" ADD CONSTRAINT "file_version_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file_object"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_lock" ADD CONSTRAINT "file_lock_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "file_object"("id") ON DELETE CASCADE ON UPDATE CASCADE;
