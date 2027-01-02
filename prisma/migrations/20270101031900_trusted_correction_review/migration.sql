-- 181 的永久证据和防改触发器保持原样。只提供有界动作，不传入 SQL。
-- 不创建角色、登录、成员关系或绑定。缺少独立封存的执行身份时保持关闭。
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '4s';

CREATE FUNCTION public.r5_review_completed(op text, target_id text, login_id text, person_id text, evidence jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
SET srvf.review_scope = '{}' AS $review$
DECLARE
    step public."AttendanceCorrectionStep"%ROWTYPE;
    result jsonb;
    context jsonb;
BEGIN
    -- 即使登录者可以 SET ROLE 到同一个 caller，也不能互换会话来源。
    IF session_user <> 'r5_human_queue_login_20261030_q1'
       OR current_user <> session_user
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

    -- 只传本次操作的参数，函数返回即恢复。会话设置不作授权依据。
    context := jsonb_build_object('op',op,'target',target_id,'login',login_id,'person',person_id);
    PERFORM set_config('srvf.review_scope', context::text, true);
    IF op = 'identity' THEN
        -- 保持 Member → User 锁序。已等锁的外层业务还要重读当前账号。
        SELECT value INTO result FROM public.r5_review_lookup;
        IF result IS DISTINCT FROM 'true'::jsonb THEN RETURN '"member-unavailable"'::jsonb; END IF;
        PERFORM set_config('srvf.review_scope', (context || '{"op":"account"}'::jsonb)::text, true);
        SELECT value INTO result FROM public.r5_review_lookup;
        RETURN coalesce(result, '"account-unavailable"'::jsonb);
    ELSIF op = 'primary' THEN
        PERFORM set_config('srvf.review_scope', (context || '{"op":"department"}'::jsonb)::text, true);
        SELECT value INTO result FROM public.r5_review_lookup;
        IF result IS DISTINCT FROM 'true'::jsonb THEN RETURN 'false'::jsonb; END IF;
        PERFORM set_config('srvf.review_scope', context::text, true);
        SELECT value INTO STRICT result FROM public.r5_review_lookup;
        RETURN result;
    ELSIF op IN ('steps','prior-first','prior-final') THEN
        SELECT value INTO STRICT result FROM public.r5_review_lookup;
        RETURN result;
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
        INSERT INTO public.r5_review_append (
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
REVOKE ALL ON FUNCTION public.r5_review_completed(text,text,text,text,jsonb) FROM PUBLIC, CURRENT_USER;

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
    GRANT SELECT ("correctionRequestId","baseSettlementVersionId","activityId","settlementRunId",
        "baseClosureRevision","requestVersion","previousVersion","previousAction","stageCode","actionCode",
        "runStatus","actorUserId","actorMemberId","operationHash",note,"createdAt"),
        INSERT ("correctionRequestId","baseSettlementVersionId","activityId","settlementRunId",
        "baseClosureRevision","requestVersion","previousVersion","previousAction","stageCode","actionCode",
        "runStatus","actorUserId","actorMemberId","operationHash",note,"createdAt")
        ON public."AttendanceCorrectionStep" TO r5_review_executor_20270101;

    -- 只让封存身份持有两个视图，函数本身始终以受限队列身份运行。
    -- 行锁只在各自分支中取得。分两条语句锁人、锁号，锁部门后再查当前主归属。
    CREATE VIEW public.r5_review_lookup WITH (security_barrier=true) AS
    SELECT CASE p.ctx->>'op'
        WHEN 'identity' THEN (SELECT to_jsonb(status='ACTIVE' AND "deletedAt" IS NULL)
            FROM public."Member" WHERE id=p.ctx->>'person' FOR UPDATE)
        WHEN 'account' THEN (SELECT to_jsonb(coalesce("memberId"=p.ctx->>'person' AND status='ACTIVE', false))
            FROM public."User" WHERE id=p.ctx->>'login' AND "deletedAt" IS NULL FOR UPDATE)
        WHEN 'department' THEN (SELECT 'true'::jsonb FROM public."Organization"
            WHERE id=p.ctx->>'target' AND "deletedAt" IS NULL AND status='ACTIVE' FOR SHARE)
        WHEN 'primary' THEN to_jsonb(EXISTS (SELECT 1 FROM public.member_organization_memberships
            WHERE "organizationId"=p.ctx->>'target' AND "memberId"=p.ctx->>'person'
              AND "membershipType"='PRIMARY' AND status='ACTIVE' AND "deletedAt" IS NULL
              AND "startedAt" <= (clock_timestamp() AT TIME ZONE 'UTC') AND "endedAt" IS NULL))
        WHEN 'steps' THEN (SELECT coalesce(jsonb_agg(s ORDER BY s."requestVersion"), '[]'::jsonb)
            FROM (SELECT "correctionRequestId","baseSettlementVersionId","activityId","settlementRunId",
                  "baseClosureRevision","requestVersion","previousVersion","previousAction","stageCode","actionCode",
                  "runStatus","actorUserId","actorMemberId","operationHash",note,"createdAt"
                  FROM public."AttendanceCorrectionStep" WHERE "correctionRequestId"=p.ctx->>'target'
                  ORDER BY "requestVersion" LIMIT 4) s)
        ELSE to_jsonb(EXISTS (SELECT 1 FROM public."AttendanceCorrectionStep"
            WHERE "activityId"=p.ctx->>'target'
              AND "stageCode"=CASE WHEN p.ctx->>'op'='prior-first' THEN 'first' ELSE 'final' END
              AND ("actorUserId"=p.ctx->>'login' OR "actorMemberId"=p.ctx->>'person')))
        END AS value
    FROM (SELECT nullif(current_setting('srvf.review_scope',true),'')::jsonb AS ctx) p
    WHERE p.ctx->>'op' IN ('identity','account','department','primary','steps','prior-first','prior-final')
      AND session_user='r5_human_queue_login_20261030_q1'
      AND current_user=session_user AND current_setting('role')='none'
      AND EXISTS (SELECT 1 FROM pg_proc WHERE oid='public.r5_correction_boundary_preflight()'::regprocedure
          AND NOT prosecdef AND strpos(prosrc, 'expected_catalog CONSTANT jsonb := NULL;')=0
          AND strpos(prosrc, '::jsonb; -- R5_COMPILED_CATALOG_LITERAL')>0);

    -- 不授权查看视图内的行。只允许追加当前申请和当前操作人的一条证据。
    CREATE VIEW public.r5_review_append WITH (security_barrier=true) AS
    SELECT "correctionRequestId","baseSettlementVersionId","activityId","settlementRunId",
        "baseClosureRevision","requestVersion","previousVersion","previousAction","stageCode","actionCode",
        "runStatus","actorUserId","actorMemberId","operationHash",note,"createdAt"
    FROM public."AttendanceCorrectionStep"
    WHERE session_user='r5_human_queue_login_20261030_q1' AND current_user=session_user
      AND current_setting('role')='none'
      AND nullif(current_setting('srvf.review_scope',true),'')::jsonb->>'op'='append'
      AND "correctionRequestId"=nullif(current_setting('srvf.review_scope',true),'')::jsonb->>'target'
      AND "actorUserId"=nullif(current_setting('srvf.review_scope',true),'')::jsonb->>'login'
      AND "actorMemberId"=nullif(current_setting('srvf.review_scope',true),'')::jsonb->>'person'
      AND "operationHash" ~ '^[0-9a-f]{64}$'
      AND "runStatus" IN ('correction_open','closed','posted')
      AND ("actionCode"='reject' OR "runStatus"='correction_open')
      AND ("stageCode"<>'submit' OR "createdAt"=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::timestamp(3))
    WITH LOCAL CHECK OPTION;
    ALTER VIEW public.r5_review_lookup OWNER TO r5_review_executor_20270101;
    ALTER VIEW public.r5_review_append OWNER TO r5_review_executor_20270101;
    REVOKE ALL ON public.r5_review_lookup, public.r5_review_append FROM PUBLIC, r5_review_executor_20270101;

    -- 181 的 FOR UPDATE OF q 直接使用队列已继承的申请权限，不再另授申请表列权。
    CREATE OR REPLACE FUNCTION public.check_correction_step_anchor()
    RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER AS $anchor$
BEGIN
    PERFORM 1 FROM public."AttendanceCorrectionRequest" q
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
    -- 受限队列使用同一人的排他锁与在岗检查，不给队列底表锁权。
    IF current_user = 'r5_human_queue_login_20261030_q1' THEN
        IF public.r5_review_completed('identity', NULL, NEW."actorUserId", NEW."actorMemberId", NULL)
            IS DISTINCT FROM 'true'::jsonb THEN
            RAISE EXCEPTION 'invalid correction step actor' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;
    PERFORM 1 FROM public."User" u JOIN public."Member" m ON m.id = u."memberId"
      WHERE u.id = NEW."actorUserId" AND m.id = NEW."actorMemberId"
        AND u.status = 'ACTIVE' AND u."deletedAt" IS NULL
        AND m.status = 'ACTIVE' AND m."deletedAt" IS NULL
      FOR SHARE OF u, m;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'invalid correction step actor' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$anchor$;

    GRANT SELECT ON public.r5_review_lookup TO r5_human_queue_login_20261030_q1;
    GRANT INSERT ON public.r5_review_append TO r5_human_queue_login_20261030_q1;
    GRANT EXECUTE ON FUNCTION public.r5_review_completed(text,text,text,text,jsonb) TO r5_human_queue_login_20261030_q1;
    IF EXISTS (SELECT 1 FROM pg_class t CROSS JOIN LATERAL aclexplode(t.relacl) a
        WHERE t.oid IN ('public.r5_review_lookup'::regclass,'public.r5_review_append'::regclass)
          AND (a.grantee <> 'r5_human_queue_login_20261030_q1'::regrole OR a.grantor <> executor
            OR a.is_grantable OR a.privilege_type <> CASE t.relname
                WHEN 'r5_review_lookup' THEN 'SELECT' ELSE 'INSERT' END))
        OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN (
        'r5_human_queue_login_20261030_q1','r5_untrusted_caller_login_20261030_q1','r5_boundary_caller_h7c6')
        AND (has_function_privilege(oid, 'public.r5_review_completed(text,text,text,text,jsonb)', 'EXECUTE')
                IS DISTINCT FROM (rolname = 'r5_human_queue_login_20261030_q1')
            OR has_any_column_privilege(oid, 'public."AttendanceCorrectionStep"', 'SELECT,INSERT,UPDATE,REFERENCES')
            OR has_table_privilege(oid, 'public."AttendanceCorrectionStep"', 'DELETE,TRUNCATE,TRIGGER')))
    THEN RAISE EXCEPTION 'review access is not isolated' USING ERRCODE = '42501'; END IF;
END;
$install$;
COMMIT;
