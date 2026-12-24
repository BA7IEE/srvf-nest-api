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
-- 现有受限 HTTP 身份读者须能同次核对撤销及隔离。只对新表授权，
-- 不授予最大签发时间、写权限或转授权，不改既有更正表及角色成员关系。
REVOKE ALL ON TABLE public."UserLoginSecurity" FROM PUBLIC,
  r5_boundary_owner_h7c6, r5_boundary_caller_h7c6, r5_mat_writer_20261029_q1,
  r5_human_queue_login_20261030_q1, r5_untrusted_caller_login_20261030_q1;
DO $identity_reader$
BEGIN
  IF NOT has_table_privilege('r5_boundary_caller_h7c6', 'public."User"', 'SELECT')
    OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='r5_boundary_caller_h7c6'
      AND NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'unexpected identity reader';
  END IF;
END
$identity_reader$;
GRANT SELECT ("userId","loginValidFrom","phoneChangeHold")
  ON TABLE public."UserLoginSecurity" TO r5_boundary_caller_h7c6;

ALTER TABLE "sms_verification_codes"
  ADD COLUMN "changeKey" TEXT,
  ADD COLUMN "changeContextHash" TEXT,
  ADD COLUMN "changeAppliedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "sms_verification_codes_changeKey_key" ON "sms_verification_codes"("changeKey");
CREATE INDEX "sms_verification_codes_userId_expiresAt_idx" ON "sms_verification_codes"("userId", "expiresAt");
