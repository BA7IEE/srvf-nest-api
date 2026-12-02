-- SRV-92: the draft command reads form definitions, not submitted answers or files.
-- Include both Prisma's nested-record primary key and the relation key.
DO $srv92$
BEGIN
  IF pg_catalog.to_regrole('srvf_activity_draft') IS NULL THEN
    RETURN;
  END IF;

  GRANT SELECT (
    "id", "formVersionId", "fieldCode", "typeCode", "label", "helpText",
    "required", "visibilityCode", "exportable", "sortOrder",
    "minValue", "maxValue", "minLength", "maxLength", "maxSelections", "optionsJson",
    "purposeCode", "dataClassCode", "retentionPolicyCode", "maskingPolicyCode", "prefillSourceCode"
  ) ON TABLE public."RegistrationFormField" TO "srvf_activity_draft";
END;
$srv92$;
