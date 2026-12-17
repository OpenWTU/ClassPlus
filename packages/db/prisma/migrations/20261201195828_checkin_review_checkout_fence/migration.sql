-- CreateEnum
CREATE TYPE "CheckinReviewStatus" AS ENUM ('pending', 'approved', 'rejected', 'revoked');

-- AlterTable
ALTER TABLE "checkin_record" ADD COLUMN     "accuracy" INTEGER,
ADD COLUMN     "dist_m" INTEGER,
ADD COLUMN     "review_note" VARCHAR(200),
ADD COLUMN     "review_status" "CheckinReviewStatus" NOT NULL DEFAULT 'approved',
ADD COLUMN     "reviewed_at" TIMESTAMP(3),
ADD COLUMN     "reviewed_by" VARCHAR(32);

-- CreateTable
CREATE TABLE "checkin_challenge_use" (
    "id" BIGSERIAL NOT NULL,
    "challenge_id" BIGINT NOT NULL,
    "person_sno" VARCHAR(32) NOT NULL,
    "used_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkin_challenge_use_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "checkin_challenge_use_challenge_id_idx" ON "checkin_challenge_use"("challenge_id");

-- CreateIndex
CREATE UNIQUE INDEX "checkin_challenge_use_challenge_id_person_sno_key" ON "checkin_challenge_use"("challenge_id", "person_sno");

-- AddForeignKey
ALTER TABLE "checkin_challenge_use" ADD CONSTRAINT "checkin_challenge_use_challenge_id_fkey" FOREIGN KEY ("challenge_id") REFERENCES "checkin_challenge"("id") ON DELETE CASCADE ON UPDATE CASCADE;

