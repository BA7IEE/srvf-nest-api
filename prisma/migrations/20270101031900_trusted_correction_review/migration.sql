-- 181 的永久证据和防改触发器保持原样。只提供有界动作，不传入 SQL。
-- 不创建角色、登录、成员关系或绑定。缺少独立封存的执行身份时保持关闭。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '4s';

CREATE FUNCTION public.r5_review_completed(op text, target_id text, login_id text, person_id text, evidence jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp AS $review$
DECLARE
    step public."AttendanceCorrectionStep"%ROWTYPE;
    result jsonb;
BEGIN
    -- 即使登录者可以 SET ROLE 到同一个 caller，也不能互换会话来源。
    IF session_user <> 'r5_human_queue_login_20261030_q1'
       OR current_user <> 'r5_review_executor_20270101'
       OR current_setting('role') <> 'none' THEN
        RAISE EXCEPTION 'trusted review session required' USING ERRCODE = '42501';
    END IF;
    -- 应用已在本事务原 caller 身份完成双目录和预检。未绑定时连直调也拒绝。
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid =
        'public.r5_correction_boundary_preflight()'::regprocedure AND NOT prosecdef
        AND strpos(prosrc, 'expected_catalog CONSTANT jsonb := NULL;') = 0
        AND strpos(prosrc, '::jsonb; -- R5_COMPILED_CATALOG_LITERAL') > 0) THEN
        RAISE EXCEPTION 'review catalog not bound' USING ERRCODE = '55000';
    END IF;

    IF op = 'identity' THEN
        -- 业务行已锁。保持 Member → User 的排他锁序，再由调用方重读当前账号。
        PERFORM id FROM public."Member" WHERE id = person_id FOR UPDATE;
        IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public."Member" WHERE id = person_id
            AND status = 'ACTIVE' AND "deletedAt" IS NULL) THEN
            RETURN '"member-unavailable"'::jsonb;
        END IF;
        PERFORM id FROM public."User" WHERE id = login_id AND "deletedAt" IS NULL FOR UPDATE;
        IF NOT FOUND THEN RETURN '"account-unavailable"'::jsonb; END IF;
        RETURN to_jsonb(EXISTS (SELECT 1 FROM public."User" WHERE id = login_id
            AND "memberId" = person_id AND status = 'ACTIVE' AND "deletedAt" IS NULL));
    ELSIF op = 'primary' THEN
        PERFORM id FROM public."Organization" WHERE id = target_id
            AND "deletedAt" IS NULL AND status = 'ACTIVE' FOR SHARE;
        IF NOT FOUND THEN RETURN 'false'::jsonb; END IF;
        RETURN to_jsonb(EXISTS (SELECT 1 FROM public.member_organization_memberships
            WHERE "organizationId" = target_id AND "memberId" = person_id
            AND "membershipType" = 'PRIMARY' AND status = 'ACTIVE' AND "deletedAt" IS NULL
            AND "startedAt" <= (clock_timestamp() AT TIME ZONE 'UTC') AND "endedAt" IS NULL));
    ELSIF op = 'steps' THEN
        SELECT coalesce(jsonb_agg(s ORDER BY s."requestVersion"), '[]'::jsonb) INTO result
        FROM (SELECT * FROM public."AttendanceCorrectionStep"
            WHERE "correctionRequestId" = target_id ORDER BY "requestVersion" LIMIT 4) s;
        RETURN result;
    ELSIF op IN ('prior-first', 'prior-final') THEN
        RETURN to_jsonb(EXISTS (SELECT 1 FROM public."AttendanceCorrectionStep"
            WHERE "activityId" = target_id
            AND "stageCode" = CASE WHEN op = 'prior-first' THEN 'first' ELSE 'final' END
            AND ("actorUserId" = login_id OR "actorMemberId" = person_id)));
    ELSIF op = 'append' THEN
        -- 固定单、操作人和列。181 的版本、当时身份、意见、前驱和唯一性校验仍会执行。
        step := jsonb_populate_record(NULL::public."AttendanceCorrectionStep", evidence);
        IF (step."correctionRequestId" = target_id AND step."actorUserId" = login_id
            AND step."actorMemberId" = person_id AND step."operationHash" ~ '^[0-9a-f]{64}$'
            AND step."runStatus" IN ('correction_open', 'closed', 'posted')
            AND (step."actionCode" = 'reject' OR step."runStatus" = 'correction_open')
            AND ((step."stageCode" = 'submit' AND step."createdAt" IS NULL)
                 OR (step."stageCode" IN ('first','final') AND step."createdAt" IS NOT NULL))) IS NOT TRUE
        THEN RAISE EXCEPTION 'invalid review step' USING ERRCODE = '23514'; END IF;
        INSERT INTO public."AttendanceCorrectionStep" (
            "correctionRequestId", "baseSettlementVersionId", "activityId", "settlementRunId",
            "baseClosureRevision", "requestVersion", "previousVersion", "previousAction",
            "stageCode", "actionCode", "runStatus", "actorUserId", "actorMemberId",
            "operationHash", note, "createdAt"
        ) VALUES (
            target_id, step."baseSettlementVersionId", step."activityId", step."settlementRunId",
            step."baseClosureRevision", step."requestVersion", step."previousVersion", step."previousAction",
            step."stageCode", step."actionCode", step."runStatus", login_id, person_id,
            step."operationHash", step.note, coalesce(step."createdAt", CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        );
        RETURN to_jsonb(step."requestVersion");
    END IF;
    RAISE EXCEPTION 'unsupported review operation' USING ERRCODE = '42501';
END;
$review$;
REVOKE ALL ON FUNCTION public.r5_review_completed(text,text,text,text,jsonb) FROM PUBLIC;

DO $install$
DECLARE
    executor oid := to_regrole('r5_review_executor_20270101');
BEGIN
    -- 不接受环境中的默认额外授权，包括给普通登录的默认 EXECUTE。
    IF EXISTS (SELECT 1 FROM pg_proc f CROSS JOIN LATERAL aclexplode(
        coalesce(f.proacl, acldefault('f', f.proowner))) a
        WHERE f.oid = 'public.r5_review_completed(text,text,text,text,jsonb)'::regprocedure
        AND a.grantee <> f.proowner)
    THEN RAISE EXCEPTION 'unexpected default review grants' USING ERRCODE = '42501'; END IF;
    IF executor IS NULL THEN RETURN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE oid = executor AND NOT
        (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
        OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = executor OR roleid = executor)
        OR EXISTS (SELECT 1 FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass
            AND refobjid = executor AND deptype IN ('o','a'))
        OR has_schema_privilege(executor, 'public', 'CREATE')
        OR NOT has_schema_privilege(executor, 'public', 'USAGE')
        OR EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid = 'r5_human_queue_login_20261030_q1'::regrole)
        OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'r5_human_queue_login_20261030_q1'
            AND NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    THEN RAISE EXCEPTION 'sealed review executor required' USING ERRCODE = '42501'; END IF;

    -- PostgreSQL 行锁需要至少一列 UPDATE。只有无登录、不可切换的执行身份持有该列权。
    GRANT SELECT (id, status, "deletedAt"), UPDATE (id) ON public."Member" TO r5_review_executor_20270101;
    GRANT SELECT (id, "memberId", status, "deletedAt"), UPDATE (id) ON public."User" TO r5_review_executor_20270101;
    GRANT SELECT (id, status, "deletedAt"), UPDATE (id) ON public."Organization" TO r5_review_executor_20270101;
    GRANT SELECT ("memberId", "organizationId", "membershipType", status, "deletedAt", "startedAt", "endedAt")
        ON public.member_organization_memberships TO r5_review_executor_20270101;
    GRANT SELECT (id, version, "baseClosureRevision", "statusCode", "requestHash", "submittedByUserId",
        "reviewedByUserId", "reviewedAt", "reviewNote"), UPDATE (id)
        ON public."AttendanceCorrectionRequest" TO r5_review_executor_20270101;
    GRANT SELECT ("correctionRequestId","baseSettlementVersionId","activityId","settlementRunId",
        "baseClosureRevision","requestVersion","previousVersion","previousAction","stageCode","actionCode",
        "runStatus","actorUserId","actorMemberId","operationHash",note,"createdAt"),
        INSERT ("correctionRequestId","baseSettlementVersionId","activityId","settlementRunId",
        "baseClosureRevision","requestVersion","previousVersion","previousAction","stageCode","actionCode",
        "runStatus","actorUserId","actorMemberId","operationHash",note,"createdAt")
        ON public."AttendanceCorrectionStep" TO r5_review_executor_20270101;
    ALTER FUNCTION public.r5_review_completed(text,text,text,text,jsonb) OWNER TO r5_review_executor_20270101;
    ALTER FUNCTION public.r5_review_completed(text,text,text,text,jsonb) SECURITY DEFINER;
    GRANT EXECUTE ON FUNCTION public.r5_review_completed(text,text,text,text,jsonb) TO r5_human_queue_login_20261030_q1;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN (
        'r5_human_queue_login_20261030_q1','r5_untrusted_caller_login_20261030_q1','r5_boundary_caller_h7c6')
        AND (has_function_privilege(oid, 'public.r5_review_completed(text,text,text,text,jsonb)', 'EXECUTE')
                IS DISTINCT FROM (rolname = 'r5_human_queue_login_20261030_q1')
            OR has_any_column_privilege(oid, 'public."AttendanceCorrectionStep"', 'SELECT,INSERT,UPDATE,REFERENCES')
            OR has_table_privilege(oid, 'public."AttendanceCorrectionStep"', 'DELETE,TRUNCATE,TRIGGER')))
    THEN RAISE EXCEPTION 'review access is not isolated' USING ERRCODE = '42501'; END IF;
END;
$install$;
COMMIT;
