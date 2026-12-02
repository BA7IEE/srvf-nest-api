-- Use only with the audited zero-SELECT baseline for these columns.
-- Do not use this inverse where any listed grant predated SRV-92.
BEGIN;
DO $srv92$
BEGIN
  IF pg_catalog.to_regrole('srvf_activity_draft') IS NULL THEN
    RETURN;
  END IF;

  REVOKE SELECT (
    "id", "formVersionId", "fieldCode", "typeCode", "label", "helpText",
    "required", "visibilityCode", "exportable", "sortOrder",
    "minValue", "maxValue", "minLength", "maxLength", "maxSelections", "optionsJson",
    "purposeCode", "dataClassCode", "retentionPolicyCode", "maskingPolicyCode", "prefillSourceCode"
  ) ON TABLE public."RegistrationFormField" FROM "srvf_activity_draft" RESTRICT;
END;
$srv92$;
COMMIT;
