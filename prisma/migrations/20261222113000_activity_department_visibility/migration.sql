-- The host department is the Activity.organizationId, independent of registration mode.
-- Existing NULL activity scopes and explicitly restricted places are left unchanged.
BEGIN;
ALTER TABLE "Activity"
  DROP CONSTRAINT "activity_visibility_code_check",
  ADD CONSTRAINT "activity_visibility_code_check"
    CHECK ("visibilityCode" IS NULL OR "visibilityCode" IN ('internal', 'department', 'invitation'));
ALTER TABLE "ActivityPlace" ALTER COLUMN "visibilityCode" SET DEFAULT 'public';
COMMIT;
