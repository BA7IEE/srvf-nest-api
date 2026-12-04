BEGIN;

-- Preserve the immutable shadow evidence already recorded, including its opaque source IDs.
-- The original source is gone: these three historical receipt tables must never accept new rows.
-- Replacing the existing functions preserves their trigger attachments and existing ACLs.
CREATE OR REPLACE FUNCTION public.csar_insert_guard_fn()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'legacy attendance shadow attempts are retired' USING ERRCODE = '23514';
END;
$$;

CREATE OR REPLACE FUNCTION public.cslsa_insert_guard_fn()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'legacy attendance shadow source anchors are retired' USING ERRCODE = '23514';
END;
$$;

CREATE OR REPLACE FUNCTION public.cscr_insert_guard_fn()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'legacy attendance shadow comparisons are retired' USING ERRCODE = '23514';
END;
$$;

-- Remove obsolete INSERT grants when the separately provisioned runtime roles exist.
DO $acl$
DECLARE
  runtime_role name;
BEGIN
  FOR runtime_role IN SELECT rolname FROM pg_roles
    WHERE rolname IN ('srvf_shadow_runtime', 'srvf_shadow_runtime_w98_fixture')
  LOOP
    EXECUTE format(
      'REVOKE INSERT ON public."ContributionShadowAttemptReceipt", ' ||
      'public."ContributionShadowComparisonReceipt", public."ContributionShadowTerminalReceipt" FROM %I',
      runtime_role
    );
  END LOOP;
END;
$acl$;

ALTER TABLE "ContributionShadowAttemptReceipt" DROP CONSTRAINT csar_sheet_activity_fk;
ALTER TABLE "ContributionShadowLegacySourceAnchor"
  DROP CONSTRAINT cslsa_sheet_activity_fk,
  DROP CONSTRAINT cslsa_record_chain_fk;
ALTER TABLE "ContributionShadowComparisonReceipt" DROP CONSTRAINT cscr_record_chain_fk;

-- Default RESTRICT deliberately fails if an unreviewed view or FK still depends on a table.
DROP TABLE "AttendanceRecord";
DROP TABLE "AttendanceSheet";
DROP TABLE activity_check_ins;

-- Do not match a wildcard: attendance.read.sheet still protects modern read endpoints.
CREATE TEMP TABLE retired_attendance_permission_ids ON COMMIT DROP AS
SELECT id FROM permissions WHERE code IN (
  'attendance.approve.sheet', 'attendance.create.sheet', 'attendance.delete.sheet',
  'attendance.final-approve.sheet', 'attendance.final-reject.sheet',
  'attendance.final-return.sheet', 'attendance.reject.sheet', 'attendance.reopen.sheet',
  'attendance.return.sheet', 'attendance.update.sheet'
);

DELETE FROM delegation_grant_permissions
WHERE "permissionId" IN (SELECT id FROM retired_attendance_permission_ids);
DELETE FROM role_permissions
WHERE "permissionId" IN (SELECT id FROM retired_attendance_permission_ids);
DELETE FROM permissions
WHERE id IN (SELECT id FROM retired_attendance_permission_ids);

COMMIT;
