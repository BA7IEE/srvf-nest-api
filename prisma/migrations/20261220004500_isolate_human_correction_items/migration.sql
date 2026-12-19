-- Move the existing 155 column capability, never general DML. The public
-- application still needs its own items for imports and ordinary settlement.
-- No first-launch Human job is allowed to straddle this boundary.
BEGIN;
SET LOCAL lock_timeout = '4s';
LOCK TABLE public."ActivityBatchJob", public."ActivityBatchJobItem" IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public."ActivityBatchJob" WHERE "jobTypeCode" = 'human_correction_commit')
    OR EXISTS (SELECT 1 FROM public."ActivityBatchJobItem" WHERE "itemKey" = 'human-correction-commit:v2') THEN
    RAISE EXCEPTION 'Human correction jobs already present; stop before moving item authority';
  END IF;
END;
$guard$;

CREATE TABLE public."HumanCorrectionJobItem" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "jobId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "statusCode" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastErrorCode" TEXT,
    "safeMessage" TEXT,
    "resourceType" TEXT,
    "resourceId" TEXT,
    "payloadHash" TEXT,
    "resultReference" TEXT,

    CONSTRAINT "HumanCorrectionJobItem_pkey" PRIMARY KEY ("id")
);
ALTER TABLE public."HumanCorrectionJobItem"
  ADD CONSTRAINT human_correction_job_item_attempts_check CHECK ("attempts" >= 0),
  ADD CONSTRAINT human_correction_job_item_key_check CHECK ("itemKey" = 'human-correction-commit:v2'),
  ADD CONSTRAINT "HumanCorrectionJobItem_jobId_fkey" FOREIGN KEY ("jobId")
    REFERENCES public."ActivityBatchJob"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE UNIQUE INDEX human_correction_job_item_job_key ON public."HumanCorrectionJobItem" ("jobId");

-- Default grants vary by installation. Remove inherited defaults from this
-- newly created object in the same transaction, never change global defaults.
REVOKE ALL ON public."HumanCorrectionJobItem" FROM PUBLIC;
DO $seal$
DECLARE grantee_name name;
BEGIN
  FOR grantee_name IN
    SELECT DISTINCT r.rolname FROM pg_catalog.pg_class c
    CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a
    JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
    WHERE c.oid = 'public."HumanCorrectionJobItem"'::regclass AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON public."HumanCorrectionJobItem" FROM %I', grantee_name);
  END LOOP;
END;
$seal$;
GRANT SELECT ("id","createdAt","updatedAt","jobId","itemKey","statusCode","attempts","lastErrorCode",
              "safeMessage","resourceType","resourceId","payloadHash","resultReference"),
      INSERT ("id","createdAt","updatedAt","jobId","itemKey","statusCode","attempts",
              "resourceType","resourceId","payloadHash","resultReference"),
      UPDATE ("updatedAt","statusCode","attempts","lastErrorCode","safeMessage","resultReference")
  ON public."HumanCorrectionJobItem" TO r5_human_queue_login_20261030_q1;
-- Compare the two explicit ACLs before the move becomes visible. Abort the
-- entire transaction on drift, including a missing grant or WITH GRANT OPTION.
DO $compare$
DECLARE p oid := 'r5_human_queue_login_20261030_q1'::regrole;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE oid=p
      AND rolinherit AND NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    OR pg_catalog.has_table_privilege(p, 'public."ActivityBatchJobItem"', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
    OR EXISTS (
      WITH rights AS (
        SELECT a.attrelid, a.attname, g.privilege_type, g.is_grantable, g.grantor
        FROM pg_catalog.pg_attribute a
        CROSS JOIN LATERAL pg_catalog.aclexplode(a.attacl) g
        WHERE g.grantee=p AND NOT a.attisdropped AND a.attnum>0
          AND a.attrelid IN ('public."ActivityBatchJobItem"'::regclass,
                             'public."HumanCorrectionJobItem"'::regclass)
      )
      SELECT 1 FROM rights
      GROUP BY attname,privilege_type,is_grantable,grantor
      HAVING count(DISTINCT attrelid) <> 2 OR is_grantable
    )
  THEN RAISE EXCEPTION 'Expected sealed correction identity and exact item column grants' USING ERRCODE='42501';
  END IF;
END;
$compare$;
REVOKE ALL ("id","createdAt","updatedAt","jobId","itemKey","statusCode","attempts","lastErrorCode",
            "safeMessage","resourceType","resourceId","payloadHash","resultReference")
  ON public."ActivityBatchJobItem" FROM r5_human_queue_login_20261030_q1;
-- A role or PUBLIC grant must not leave the queue login with effective access.
DO $verify_move$
DECLARE p oid := 'r5_human_queue_login_20261030_q1'::regrole;
BEGIN
  IF pg_catalog.has_table_privilege(p, 'public."ActivityBatchJobItem"', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
    OR pg_catalog.has_any_column_privilege(p, 'public."ActivityBatchJobItem"', 'SELECT,INSERT,UPDATE,REFERENCES')
  THEN RAISE EXCEPTION 'Correction login still has access to ordinary items' USING ERRCODE='42501';
  END IF;
END;
$verify_move$;
COMMIT;
