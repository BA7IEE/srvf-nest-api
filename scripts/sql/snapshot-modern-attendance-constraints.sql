-- Use the same psql server version and search_path for both snapshots.
-- Run before and after the retirement migration on the disposable upgrade database and diff.
SET search_path = public, pg_catalog;
SELECT c.relname, k.conname, k.convalidated, pg_get_constraintdef(k.oid)
FROM pg_constraint k
JOIN pg_class c ON c.oid = k.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'ActivityParticipationIdentity', 'AttendanceQrCredential', 'AttendancePunchEvent',
    'ParticipantServiceSegmentRevision', 'OfflinePackage', 'OfflinePunchReviewItem',
    'EvidenceSeal', 'AttendanceSettlementVersion', 'ParticipantSettlementResultRevision',
    'LedgerPostingBatch', 'ParticipationLedgerEntry', 'ActivitySettlementClosureRevision'
  )
ORDER BY c.relname COLLATE "C", k.conname COLLATE "C";
