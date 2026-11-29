# t395 accept-path ACL (draft only)

These REVOKE scripts match the statement-pinned grants recorded in the
`20261129024500_admission_capacity_reservation_for_update` migration.

The grants close the t392 leftover `42501` on official
`FOR UPDATE OF r` in `activity-registration-lifecycle.service.ts`:

- `srvf_activity_admission`: SELECT+UPDATE on seven used
  `CapacityReservation` columns (`id`, `identityId`, `reservationType`,
  `memberId`, `activityId`, `bucketId`, `status`)
- `srvf_activity_admission`: SELECT only on five used
  `ActivityCapacityBucket` columns (`id`, `activityId`, `scopeTypeCode`,
  `scopeId`, `occupied`)

The migration no-ops when `srvf_activity_admission` is absent (CI/dev/smoke) and applies the grants when the role exists (official accept).

They are companions only. Do not execute them unless rolling a grant
back. Do not add GRANT OPTION, SUPERUSER, PUBLIC, or other databases.
Do not grant INSERT/DELETE or table-level privileges. Do not change
registration, review, or api grants on these tables.
