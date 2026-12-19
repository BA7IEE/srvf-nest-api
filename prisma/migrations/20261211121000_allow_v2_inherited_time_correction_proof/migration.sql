BEGIN;

-- The V3 proof still belongs to one originating correction via its own
-- unique correctionManifestId. Later legacy V2 manifests may reference it only
-- through the existing composite FK and direct-predecessor insert guard.
DROP INDEX "ptcm_source_proof_key";
DROP INDEX "ptcm_source_proof_anchor_key";
CREATE INDEX "ptcm_source_proof_idx"
  ON "ParticipationTimeCorrectionManifest" ("sourceProofId");

COMMIT;
