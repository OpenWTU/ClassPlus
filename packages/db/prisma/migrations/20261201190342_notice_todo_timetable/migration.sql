-- CreateTable
CREATE TABLE "notice_notice" (
    "id" BIGSERIAL NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "content" TEXT NOT NULL,
    "category" VARCHAR(20) NOT NULL DEFAULT 'general',
    "status" VARCHAR(16) NOT NULL DEFAULT 'published',
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "attachments" JSONB,
    "published_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "author_sno" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "notice_notice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notice_read" (
    "id" BIGSERIAL NOT NULL,
    "notice_id" BIGINT NOT NULL,
    "person_sno" VARCHAR(32) NOT NULL,
    "read_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notice_read_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "todo_task" (
    "id" BIGSERIAL NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "kind" VARCHAR(16) NOT NULL DEFAULT 'personal',
    "assignee_sno" VARCHAR(32),
    "due_at" TIMESTAMP(3),
    "priority" INTEGER NOT NULL DEFAULT 2,
    "status" VARCHAR(16) NOT NULL DEFAULT 'open',
    "done_at" TIMESTAMP(3),
    "done_by_sno" VARCHAR(32),
    "created_by_sno" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "todo_task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timetable_period" (
    "id" BIGSERIAL NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "period" INTEGER NOT NULL,
    "start_time" VARCHAR(8) NOT NULL,
    "end_time" VARCHAR(8) NOT NULL,

    CONSTRAINT "timetable_period_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timetable_slot" (
    "id" BIGSERIAL NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "teacher" VARCHAR(64),
    "location" VARCHAR(100),
    "weekday" INTEGER NOT NULL,
    "start_period" INTEGER NOT NULL,
    "end_period" INTEGER NOT NULL,
    "week_parity" VARCHAR(8) NOT NULL DEFAULT 'all',
    "week_start" INTEGER NOT NULL DEFAULT 1,
    "week_end" INTEGER NOT NULL DEFAULT 20,
    "color" VARCHAR(20),
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "timetable_slot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timetable_change" (
    "id" BIGSERIAL NOT NULL,
    "class_code" VARCHAR(32) NOT NULL,
    "slot_id" BIGINT,
    "date" DATE NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "payload" JSONB,
    "created_by" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "timetable_change_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notice_notice_class_code_status_pinned_published_at_idx" ON "notice_notice"("class_code", "status", "pinned", "published_at");

-- CreateIndex
CREATE INDEX "notice_read_person_sno_idx" ON "notice_read"("person_sno");

-- CreateIndex
CREATE UNIQUE INDEX "notice_read_notice_id_person_sno_key" ON "notice_read"("notice_id", "person_sno");

-- CreateIndex
CREATE INDEX "todo_task_class_code_status_due_at_idx" ON "todo_task"("class_code", "status", "due_at");

-- CreateIndex
CREATE INDEX "todo_task_assignee_sno_status_idx" ON "todo_task"("assignee_sno", "status");

-- CreateIndex
CREATE UNIQUE INDEX "timetable_period_class_code_period_key" ON "timetable_period"("class_code", "period");

-- CreateIndex
CREATE INDEX "timetable_slot_class_code_weekday_start_period_idx" ON "timetable_slot"("class_code", "weekday", "start_period");

-- CreateIndex
CREATE INDEX "timetable_change_class_code_date_idx" ON "timetable_change"("class_code", "date");

-- AddForeignKey
ALTER TABLE "notice_read" ADD CONSTRAINT "notice_read_notice_id_fkey" FOREIGN KEY ("notice_id") REFERENCES "notice_notice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "timetable_change" ADD CONSTRAINT "timetable_change_slot_id_fkey" FOREIGN KEY ("slot_id") REFERENCES "timetable_slot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

