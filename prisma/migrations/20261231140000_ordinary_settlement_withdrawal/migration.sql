BEGIN;
CREATE TABLE "AttendanceSettlementWithdrawalReceipt" (
  "settlementVersionId" TEXT PRIMARY KEY,
  "settlementRunId" TEXT NOT NULL,
  "activityId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "operationKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT aswr_actor_fk FOREIGN KEY ("actorUserId") REFERENCES "User"(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT aswr_run_fk FOREIGN KEY ("settlementRunId", "activityId")
    REFERENCES "AttendanceSettlementRun"(id, "activityId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT aswr_version_fk FOREIGN KEY ("settlementVersionId", "settlementRunId")
    REFERENCES "AttendanceSettlementVersion"(id, "settlementRunId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX aswr_operation_key ON "AttendanceSettlementWithdrawalReceipt" ("operationKey");
CREATE INDEX aswr_run_idx ON "AttendanceSettlementWithdrawalReceipt" ("settlementRunId", "activityId");
CREATE INDEX aswr_actor_idx ON "AttendanceSettlementWithdrawalReceipt" ("actorUserId");
CREATE FUNCTION aswr_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'immutable attendance withdrawal' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER aswr_immutable_guard BEFORE UPDATE OR DELETE ON "AttendanceSettlementWithdrawalReceipt"
FOR EACH ROW EXECUTE FUNCTION aswr_immutable();
COMMIT;
