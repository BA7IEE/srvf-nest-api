-- 仅扩展，历史账号不设截止时间，不改变绑定、授权或档案资料。
ALTER TYPE "SmsPurpose" ADD VALUE 'MEMBER_PHONE_CHANGE';
-- 按实际签发与撤销写入，不改时长更正已校验的 User 结构、旧数据或角色授权。
CREATE TABLE "UserLoginSecurity" (
  "userId" TEXT NOT NULL,
  "loginValidFrom" TIMESTAMP(3),
  "lastIssuedAt" TIMESTAMP(3),
  "phoneChangeHold" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "login_security_has_event" CHECK ("lastIssuedAt" IS NOT NULL OR "loginValidFrom" IS NOT NULL),
  CONSTRAINT "login_hold_requires_revocation" CHECK (NOT "phoneChangeHold" OR "loginValidFrom" IS NOT NULL),
  CONSTRAINT "UserLoginSecurity_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "UserLoginSecurity_userId_fkey" FOREIGN KEY ("userId")
    REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE RESTRICT
);
ALTER TABLE "sms_verification_codes"
  ADD COLUMN "changeKey" TEXT,
  ADD COLUMN "changeContextHash" TEXT,
  ADD COLUMN "changeAppliedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "sms_verification_codes_changeKey_key" ON "sms_verification_codes"("changeKey");
CREATE INDEX "sms_verification_codes_userId_expiresAt_idx" ON "sms_verification_codes"("userId", "expiresAt");
