-- Read-only acceptance assertions for both scratch databases after migrate deploy.
-- psql -X --set ON_ERROR_STOP=1 --file scripts/sql/verify-legacy-attendance-retirement.sql
BEGIN READ ONLY;
DO $verify$
DECLARE
  table_name text;
  edge record;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['AttendanceSheet', 'AttendanceRecord', 'activity_check_ins'] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NOT NULL THEN
      RAISE EXCEPTION 'retired table still exists: %', table_name;
    END IF;
  END LOOP;

  FOREACH table_name IN ARRAY ARRAY[
    'ActivityParticipationIdentity', 'AttendancePunchEvent', 'ParticipantServiceSegmentRevision',
    'OfflinePunchReviewItem', 'AttendanceSettlementVersion', 'ParticipationLedgerEntry'
  ] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NULL THEN
      RAISE EXCEPTION 'required modern table missing: %', table_name;
    END IF;
    IF NOT EXISTS (
      SELECT FROM pg_constraint
      WHERE conrelid = to_regclass(format('public.%I', table_name))
        AND contype = 'f' AND convalidated
    ) THEN
      RAISE EXCEPTION 'no validated modern foreign keys on %', table_name;
    END IF;
  END LOOP;

  FOR edge IN SELECT * FROM (VALUES
    ('ActivityParticipationIdentity', 'ActivityRegistration'),
    ('AttendancePunchEvent', 'ActivityParticipationIdentity'),
    ('ParticipantServiceSegmentRevision', 'ActivityParticipationIdentity'),
    ('ParticipantServiceSegmentRevision', 'AttendancePunchEvent'),
    ('OfflinePunchReviewItem', 'AttendancePunchEvent'),
    ('AttendanceSettlementVersion', 'EvidenceSeal'),
    ('ParticipationLedgerEntry', 'LedgerPostingBatch'),
    ('ParticipationLedgerEntry', 'ParticipantSettlementResultRevision'),
    ('ActivitySettlementClosureRevision', 'AttendanceSettlementVersion')
  ) AS expected(child, parent)
  LOOP
    IF NOT EXISTS (
      SELECT FROM pg_constraint
      WHERE conrelid = to_regclass(format('public.%I', edge.child))
        AND confrelid = to_regclass(format('public.%I', edge.parent))
        AND contype = 'f' AND convalidated AND confdeltype = 'r'
    ) THEN
      RAISE EXCEPTION 'missing validated RESTRICT edge % -> %', edge.child, edge.parent;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT FROM public.permissions
    WHERE code IN (
      'attendance.approve.sheet', 'attendance.create.sheet', 'attendance.delete.sheet',
      'attendance.final-approve.sheet', 'attendance.final-reject.sheet',
      'attendance.final-return.sheet', 'attendance.reject.sheet', 'attendance.reopen.sheet',
      'attendance.return.sheet', 'attendance.update.sheet'
    )
  ) THEN
    RAISE EXCEPTION 'retired permission was retained or reseeded';
  END IF;
  IF NOT EXISTS (SELECT FROM public.permissions WHERE code = 'attendance.read.sheet') THEN
    RAISE EXCEPTION 'modern read permission is missing (run the normal seed first)';
  END IF;

  IF current_database() = 'srv38_upgrade_fixture' THEN
    IF NOT EXISTS (
      SELECT FROM public."ActivityRegistration"
      WHERE id = 'srv38-registration' AND "activityId" = 'srv38-activity' AND "memberId" = 'srv38-member'
    ) THEN
      RAISE EXCEPTION 'the predecessor fixture registration was not preserved';
    END IF;
    IF EXISTS (
      SELECT FROM public."ParticipationLedgerEntry" WHERE "activityId" = 'srv38-activity'
    ) THEN
      RAISE EXCEPTION 'retired synthetic data must not become committed ledger history';
    END IF;
  END IF;

  IF EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind = 'f'
      AND p.prosrc ~ '"Attendance(Sheet|Record)"|activity_check_ins'
  ) THEN
    RAISE EXCEPTION 'an SQL function still references a retired attendance table';
  END IF;
END;
$verify$;
SELECT current_database() AS fixture_database, current_setting('server_version') AS server_version,
       count(*) AS applied_migrations
FROM public._prisma_migrations
WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;
COMMIT;
