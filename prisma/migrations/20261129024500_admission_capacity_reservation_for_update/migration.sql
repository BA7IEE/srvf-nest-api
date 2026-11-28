-- Persistent, reversible column-level privileges for purpose role
-- srvf_activity_admission on public."CapacityReservation" and
-- public."ActivityCapacityBucket".
--
-- Why: after t392 MemberProfile and member_organization_memberships
-- SELECT+UPDATE grants, owner single PATCH approve still failed with
-- SQLSTATE 42501 (official-t392 receipt; requests
-- cmx0dggnu6f8f50c9642c4c0e8543716c and cmx0dggqe17e2e83cfeeb8c029f675b01,
-- pid 54544 at 2026-11-28 20:13:50 Asia/Shanghai):
--   SELECT r."id", r."identityId", r."reservationType", r."memberId",
--          r."activityId", b."activityId", b."scopeTypeCode", b."scopeId",
--          b."occupied",
--          (SELECT COUNT(*)::int FROM "CapacityReservation" active_for_bucket
--            WHERE active_for_bucket."bucketId" = b."id"
--              AND active_for_bucket."status" = 'active'),
--          i."activityId", i."memberId", i."sessionId",
--          p."activityId", p."sessionId"
--   FROM "CapacityReservation" r
--   INNER JOIN "ActivityCapacityBucket" b ON b."id" = r."bucketId"
--   INNER JOIN "ActivityParticipationIdentity" i ON i."id" = r."identityId"
--   LEFT JOIN "ActivitySessionPosition" p
--     ON r."reservationType" = 'position_participation' AND p."id" = b."scopeId"
--   WHERE r."status" = 'active'
--     AND (r."identityId" IN ($1)
--       OR (r."reservationType" = 'activity_person'
--           AND r."memberId" = $2 AND r."activityId" = $3))
--   ORDER BY r."id" ASC
--   FOR UPDATE OF r
-- This is the official statement in
-- activity-registration-lifecycle.service.ts (FOR UPDATE OF r only).
-- Admission currently has no privileges on either table.
--
-- Scope: GRANT SELECT+UPDATE on the seven used CapacityReservation
-- columns (id, identityId, reservationType, memberId, activityId,
-- bucketId, status), because the lock is FOR UPDATE OF r.
-- GRANT SELECT only on the five used ActivityCapacityBucket columns
-- (id, activityId, scopeTypeCode, scopeId, occupied); that alias is
-- not locked by this statement.
-- Do not grant INSERT, DELETE, table-level privilege, GRANT OPTION,
-- PUBLIC, other databases, or other roles.
-- Do not change registration/review/api grants already present.
-- Idempotent. Companion REVOKE:
-- docs/ops/runtime-acl/t395/revoke-admission-capacity-reservation-for-update.sql.

-- CI/dev/smoke databases do not have accept-station purpose roles.
-- Skip the GRANT there; apply it only when srvf_activity_admission exists
-- (official accept database). Do not create the role here.
DO $$
BEGIN
  IF to_regclass('public."CapacityReservation"') IS NULL THEN
    RAISE EXCEPTION 'required table public."CapacityReservation" is missing';
  END IF;
  IF to_regclass('public."ActivityCapacityBucket"') IS NULL THEN
    RAISE EXCEPTION 'required table public."ActivityCapacityBucket" is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srvf_activity_admission') THEN
    RETURN;
  END IF;

  EXECUTE $sql$
    GRANT SELECT (
      "id",
      "identityId",
      "reservationType",
      "memberId",
      "activityId",
      "bucketId",
      "status"
    ) ON TABLE public."CapacityReservation" TO "srvf_activity_admission"
  $sql$;
  EXECUTE $sql$
    GRANT UPDATE (
      "id",
      "identityId",
      "reservationType",
      "memberId",
      "activityId",
      "bucketId",
      "status"
    ) ON TABLE public."CapacityReservation" TO "srvf_activity_admission"
  $sql$;
  EXECUTE $sql$
    GRANT SELECT (
      "id",
      "activityId",
      "scopeTypeCode",
      "scopeId",
      "occupied"
    ) ON TABLE public."ActivityCapacityBucket" TO "srvf_activity_admission"
  $sql$;
END $$;
