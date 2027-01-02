-- 仅供更正服务在原事务中核对操作人、原意见、版本及前一步，证据永久保留。
-- 原七状态、DTO、原申请和历史回执不变。无回填、无新增访问授权。
BEGIN;
CREATE TABLE "AttendanceCorrectionStep" (
    "correctionRequestId" TEXT NOT NULL,
    "baseSettlementVersionId" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,
    "settlementRunId" TEXT NOT NULL,
    "baseClosureRevision" INTEGER NOT NULL,
    "requestVersion" INTEGER NOT NULL,
    "previousVersion" INTEGER,
    "previousAction" TEXT,
    "stageCode" TEXT NOT NULL,
    "actionCode" TEXT NOT NULL,
    "runStatus" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorMemberId" TEXT NOT NULL,
    "operationHash" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "acs_pkey" PRIMARY KEY ("correctionRequestId", "requestVersion"),
    CONSTRAINT "acs_request_fkey" FOREIGN KEY
        ("correctionRequestId", "baseSettlementVersionId", "activityId", "settlementRunId")
        REFERENCES "AttendanceCorrectionRequest" ("id", "baseSettlementVersionId", "activityId", "settlementRunId")
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "acs_user_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User" ("id")
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "acs_member_fkey" FOREIGN KEY ("actorMemberId") REFERENCES "Member" ("id")
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT "acs_chain_check" CHECK ((
        ("stageCode" = 'submit' AND "requestVersion" = 0 AND "actionCode" = 'submit'
         AND "previousVersion" IS NULL AND "previousAction" IS NULL AND "note" IS NULL)
        OR
        ("actionCode" IN ('approve', 'return', 'reject')
         AND ("actionCode" <> 'return' OR NULLIF(btrim("note"), '') IS NOT NULL)
         AND (("stageCode" = 'first' AND "requestVersion" = 1 AND "previousVersion" = 0
               AND "previousAction" = 'submit')
              OR ("stageCode" = 'final' AND "requestVersion" = 2 AND "previousVersion" = 1
                  AND "previousAction" = 'approve')))
    ) IS TRUE)
);

CREATE UNIQUE INDEX "acs_action_key" ON "AttendanceCorrectionStep" ("correctionRequestId", "requestVersion", "actionCode");
CREATE UNIQUE INDEX "acs_member_key" ON "AttendanceCorrectionStep" ("correctionRequestId", "actorMemberId");
CREATE UNIQUE INDEX "acs_user_key" ON "AttendanceCorrectionStep" ("correctionRequestId", "actorUserId");
CREATE INDEX "acs_activity_member_idx" ON "AttendanceCorrectionStep" ("activityId", "actorMemberId", "stageCode");

-- 同一申请只接受精确前驱，退回或拒绝都不能作为终审前驱。
ALTER TABLE "AttendanceCorrectionStep" ADD CONSTRAINT "acs_predecessor_fkey"
    FOREIGN KEY ("correctionRequestId", "previousVersion", "previousAction")
    REFERENCES "AttendanceCorrectionStep" ("correctionRequestId", "requestVersion", "actionCode")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- 当时同一人在岗使用的账号与队员号必须相符。不能把可变的 User.memberId
-- 做成永久复合外键，否则后续换号会改写证据或被历史错误阻塞。
CREATE FUNCTION check_correction_step_anchor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM "AttendanceCorrectionRequest" q
      WHERE q.id = NEW."correctionRequestId" AND q.version = NEW."requestVersion"
        AND q."baseClosureRevision" = NEW."baseClosureRevision"
        AND ((NEW."stageCode" = 'submit' AND q."statusCode" = 'pending'
              AND q."requestHash" = NEW."operationHash" AND q."submittedByUserId" = NEW."actorUserId")
             OR (NEW."stageCode" IN ('first', 'final')
                 AND q."reviewedByUserId" = NEW."actorUserId" AND q."reviewedAt" = NEW."createdAt"
                 AND q."reviewNote" IS NOT DISTINCT FROM NEW."note"
                 AND q."statusCode" = CASE
                   WHEN NEW."actionCode" = 'return' THEN 'returned'
                   WHEN NEW."actionCode" = 'reject' THEN 'rejected'
                   WHEN NEW."stageCode" = 'first' THEN 'pending'
                   ELSE 'approved' END))
      FOR UPDATE OF q;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'invalid correction step version' USING ERRCODE = '23514';
    END IF;
    PERFORM 1 FROM "User" u JOIN "Member" m ON m.id = u."memberId"
      WHERE u.id = NEW."actorUserId" AND m.id = NEW."actorMemberId"
        AND u.status = 'ACTIVE' AND u."deletedAt" IS NULL
        AND m.status = 'ACTIVE' AND m."deletedAt" IS NULL
      FOR SHARE OF u, m;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'invalid correction step actor' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER acs_anchor BEFORE INSERT ON "AttendanceCorrectionStep"
    FOR EACH ROW EXECUTE FUNCTION check_correction_step_anchor();

CREATE FUNCTION deny_correction_step_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'immutable correction step' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER acs_immutable
    BEFORE UPDATE OR DELETE ON "AttendanceCorrectionStep"
    FOR EACH STATEMENT EXECUTE FUNCTION deny_correction_step_mutation();
CREATE TRIGGER acs_no_truncate
    BEFORE TRUNCATE ON "AttendanceCorrectionStep"
    FOR EACH STATEMENT EXECUTE FUNCTION deny_correction_step_mutation();
COMMIT;
