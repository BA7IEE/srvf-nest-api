-- V2 drift recovery already locks the run, request, application, version and batch.
-- Release only that failed batch's unused reversal reservations. The API role does
-- not need DELETE on historical claims, nor the ability to call this independently.
BEGIN;
CREATE FUNCTION public.release_voided_v2_reversal_claims() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  failed_batch text;
  activity text;
BEGIN
  IF TG_RELID <> 'public."AttendanceSettlementVersion"'::regclass OR TG_OP <> 'UPDATE'
     OR OLD.id IS DISTINCT FROM NEW.id
     OR OLD."settlementRunId" IS DISTINCT FROM NEW."settlementRunId"
     OR OLD.version IS DISTINCT FROM NEW.version
     OR OLD."contributionRegimeCode" <> 'legacy' OR NEW."contributionRegimeCode" <> 'legacy'
     OR OLD."statusCode" <> 'approved' OR NEW."statusCode" <> 'voided' THEN
    RETURN NEW;
  END IF;
  SELECT b.id, q."activityId" INTO failed_batch, activity
  FROM public."CorrectionApplication" a
  JOIN public."AttendanceCorrectionRequest" q ON q.id = a."correctionRequestId"
  JOIN public."LedgerPostingBatch" b ON b.id = a."newPostingBatchId"
  JOIN public."AttendanceSettlementRun" r ON r.id = q."settlementRunId"
  WHERE a."newSettlementVersionId" = NEW.id AND a."statusCode" = 'failed'
    AND NOT EXISTS (
      SELECT FROM public."CorrectionApplication" other
      WHERE other."newSettlementVersionId" = NEW.id AND other.id <> a.id
    )
    AND q."statusCode" = 'approved' AND q."requestedChangeJson"->>'schemaVersion' = '2'
    AND r.id = NEW."settlementRunId" AND r."activityId" = q."activityId"
    AND r."statusCode" = 'posting' AND r."currentSubmittedVersion" = NEW.version
    AND b."settlementRunId" = r.id AND b."settlementVersionId" = NEW.id
    AND b."statusCode" = 'failed' AND b."failedAt" IS NOT NULL AND b."committedAt" IS NULL;
  IF NOT FOUND THEN RETURN NEW; END IF;
  DELETE FROM public."LedgerEntryReversalClaim" claim
  USING public."ParticipationLedgerEntry" stale
  JOIN public."ParticipationLedgerEntry" original
    ON original.id = stale."reversesEntryId"
    AND original."activityId" = stale."activityId"
    AND original."memberId" = stale."memberId"
    AND original."sessionId" = stale."sessionId"
    AND original."participationIdentityId" = stale."participationIdentityId"
    AND original."reversesEntryId" IS NULL
  JOIN public."LedgerPostingBatch" posted
    ON posted.id = original."postingBatchId" AND posted."statusCode" = 'committed'
    AND posted."settlementRunId" = NEW."settlementRunId"
  WHERE stale."postingBatchId" = failed_batch AND stale."activityId" = activity
    AND stale."reversesEntryId" = claim."originalEntryId"
    AND NOT EXISTS (
      SELECT 1 FROM public."ParticipationLedgerEntry" other
      JOIN public."LedgerPostingBatch" batch ON batch.id = other."postingBatchId"
      WHERE other."reversesEntryId" = claim."originalEntryId"
        AND batch."statusCode" IN ('preparing', 'ready', 'committed')
    );
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.release_voided_v2_reversal_claims() FROM PUBLIC;
CREATE TRIGGER v2_failed_correction_claim_release
AFTER UPDATE OF "statusCode" ON public."AttendanceSettlementVersion"
FOR EACH ROW WHEN (OLD."statusCode" = 'approved' AND NEW."statusCode" = 'voided'
                    AND NEW."contributionRegimeCode" = 'legacy')
EXECUTE FUNCTION public.release_voided_v2_reversal_claims();
COMMIT;
