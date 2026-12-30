-- SQL NULL means no recorded choice. An explicit choice is private to the signing
-- account/member and its confirmed context. It is neither a session ticket nor a reservation.
-- Internal IDs use the original letter-led form or canonical 8-4-4-4-12 UUID text.
-- sessions is keyed by session ID. [] means no position chosen, [id] selects one.
-- The binding, handoff history, schedule and eligibility must be rechecked before use.
BEGIN;

ALTER TABLE "Activity"
  ADD COLUMN "ownerParticipationIntent" JSONB,
  ADD CONSTRAINT activity_owner_participation_intent_check CHECK (
    "ownerParticipationIntent" IS NULL OR
    jsonb_path_match(
      "ownerParticipationIntent",
      $shape$strict
        $.type() == "object"
        && $.schemaVersion == 1
        && !exists($.keyvalue() ? (!(@.key like_regex "^(schemaVersion|mode|confirmedByUserId|confirmedMemberId|basisHash|sessions)$")))
        && $.confirmedByUserId like_regex "^([A-Za-z][A-Za-z0-9_-]{0,127}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$"
        && $.confirmedMemberId like_regex "^([A-Za-z][A-Za-z0-9_-]{0,127}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$"
        && $.basisHash like_regex "^[0-9a-f]{64}$"
        && $.sessions.type() == "object"
        && (($.mode == "manage_only" && !exists($.sessions.*))
            || ($.mode == "participate" && exists($.sessions.*)))
        && !exists($.sessions.keyvalue() ? (!(@.key like_regex "^([A-Za-z][A-Za-z0-9_-]{0,127}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$") || @.value.type() != "array"))
        && !exists($.sessions.* ? (@.size() > 1))
        && !exists($.sessions.*[*] ? (@.type() != "string" || !(@ like_regex "^([A-Za-z][A-Za-z0-9_-]{0,127}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$")))$shape$::text::jsonpath,
      '{}'::jsonb, true
    ) IS TRUE
  );

-- Only the initial review (including direct publication) may hold a new choice.
-- The two legacy audience selectors remain untouched for existing requests.
-- A directed choice contains one typed set of internal IDs, never a recipient snapshot.
ALTER TABLE "activity_publish_reviews"
  ADD COLUMN "recruitmentModeCode" TEXT,
  ADD COLUMN "recruitmentTargets" JSONB,
  ADD CONSTRAINT activity_publish_reviews_recruitment_check CHECK ((
    ("recruitmentModeCode" IS NULL AND "recruitmentTargets" IS NULL)
    OR (
      "requestType" = 'initial'
      AND "audienceTagCodes" IS NULL AND "audienceOrganizationIds" IS NULL
      AND "recruitmentModeCode" IS NOT NULL AND "recruitmentTargets" IS NOT NULL
      AND (
        ("recruitmentModeCode" IN ('none', 'team') AND "recruitmentTargets" = '[]'::jsonb)
        OR (
          "recruitmentModeCode" IN ('departments', 'members')
          AND jsonb_path_match(
            "recruitmentTargets",
            $targets$strict
              $.type() == "object"
              && exists($.*)
              && !exists($.keyvalue() ? (@.key != $mode))
              && $.*.type() == "object"
              && exists($.*.*)
              && !exists($.*.keyvalue() ? (!(@.key like_regex "^([A-Za-z][A-Za-z0-9_-]{0,127}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$")
                    || @.value.type() != "boolean" || @.value != true))$targets$::jsonpath,
            jsonb_build_object('mode', "recruitmentModeCode"), true
          )
        )
      )
    )
  ) IS TRUE);

COMMIT;
