-- 仅扩展，历史账号不设截止时间，不改变绑定、授权或档案资料。
ALTER TYPE "SmsPurpose" ADD VALUE 'MEMBER_PHONE_CHANGE';
ALTER TABLE "User"
  ADD COLUMN "loginValidFrom" TIMESTAMP(3),
  ADD COLUMN "phoneChangeHold" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "user_phone_change_hold_disabled" CHECK (NOT "phoneChangeHold" OR "status" = 'DISABLED');
ALTER TABLE "sms_verification_codes"
  ADD COLUMN "changeKey" TEXT,
  ADD COLUMN "changeContextHash" TEXT,
  ADD COLUMN "changeAppliedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "sms_verification_codes_changeKey_key" ON "sms_verification_codes"("changeKey");
CREATE INDEX "sms_verification_codes_userId_expiresAt_idx" ON "sms_verification_codes"("userId", "expiresAt");
