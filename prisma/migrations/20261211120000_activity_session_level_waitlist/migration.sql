BEGIN;

ALTER TABLE "ActivityAllocationCandidate"
  DROP CONSTRAINT "activity_allocation_candidate_result_rank_shape_check",
  ADD CONSTRAINT "activity_allocation_candidate_result_rank_shape_check"
  CHECK (
    ("resultCode" IS NULL
      AND "waitlistRank" IS NULL
      AND "waitlistPositionId" IS NULL)
    OR
    ("resultCode" IS NOT NULL AND (
      ("resultCode" IN ('allocated', 'not_selected')
        AND "waitlistRank" IS NULL
        AND "waitlistPositionId" IS NULL)
      OR
      ("resultCode" = 'waitlisted'
        AND "waitlistRank" IS NOT NULL)
    ))
  );

CREATE UNIQUE INDEX "activity_allocation_candidate_batch_session_rank_unique"
ON "ActivityAllocationCandidate" ("allocationBatchId", "waitlistRank")
WHERE "waitlistRank" IS NOT NULL AND "waitlistPositionId" IS NULL;

COMMIT;
