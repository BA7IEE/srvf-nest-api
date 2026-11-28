-- Companion REVOKE only. Do not execute unless rolling back the t395
-- admission CapacityReservation SELECT+UPDATE and ActivityCapacityBucket
-- SELECT grants.
REVOKE SELECT (
  "id",
  "identityId",
  "reservationType",
  "memberId",
  "activityId",
  "bucketId",
  "status"
) ON TABLE public."CapacityReservation" FROM "srvf_activity_admission";

REVOKE UPDATE (
  "id",
  "identityId",
  "reservationType",
  "memberId",
  "activityId",
  "bucketId",
  "status"
) ON TABLE public."CapacityReservation" FROM "srvf_activity_admission";

REVOKE SELECT (
  "id",
  "activityId",
  "scopeTypeCode",
  "scopeId",
  "occupied"
) ON TABLE public."ActivityCapacityBucket" FROM "srvf_activity_admission";
