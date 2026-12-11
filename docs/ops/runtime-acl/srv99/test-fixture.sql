CREATE ROLE srvf_activity_draft LOGIN NOINHERIT CONNECTION LIMIT 2;
CREATE ROLE srv92_other LOGIN NOINHERIT;

CREATE TABLE public."Activity" (
  id text PRIMARY KEY, "deletedAt" timestamp, "initiatorMemberId" text NOT NULL, "statusCode" text NOT NULL
);
CREATE TABLE public."RegistrationFormVersion" (
  id text PRIMARY KEY, "activityId" text NOT NULL REFERENCES public."Activity",
  version integer NOT NULL, "statusCode" text NOT NULL, "workflowRevision" integer NOT NULL, "schemaHash" text
);
CREATE TABLE public."RegistrationFormField" (
  id text PRIMARY KEY, "formVersionId" text NOT NULL REFERENCES public."RegistrationFormVersion",
  "createdAt" timestamp NOT NULL DEFAULT now(), "updatedAt" timestamp NOT NULL DEFAULT now(),
  "fieldCode" text NOT NULL, "typeCode" text NOT NULL, label text NOT NULL, "helpText" text,
  required boolean NOT NULL, "visibilityCode" text NOT NULL, exportable boolean NOT NULL,
  "sortOrder" integer NOT NULL, "minValue" numeric(18,6), "maxValue" numeric(18,6),
  "minLength" integer, "maxLength" integer, "maxSelections" integer, "optionsJson" jsonb,
  "purposeCode" text, "dataClassCode" text, "retentionPolicyCode" text, "maskingPolicyCode" text,
  "prefillSourceCode" text
);
GRANT USAGE ON SCHEMA public TO srvf_activity_draft, srv92_other;
GRANT SELECT (id, "deletedAt", "initiatorMemberId", "statusCode")
  ON public."Activity" TO srvf_activity_draft;
GRANT SELECT (id, "activityId", version, "statusCode", "workflowRevision", "schemaHash")
  ON public."RegistrationFormVersion" TO srvf_activity_draft;
INSERT INTO public."Activity" VALUES ('c000000000000000000000092', NULL, 'synthetic-owner', 'draft');
INSERT INTO public."RegistrationFormVersion" VALUES
  ('form-srv92', 'c000000000000000000000092', 1, 'draft', 0, NULL);
INSERT INTO public."RegistrationFormField"
  (id, "formVersionId", "fieldCode", "typeCode", label, required, "visibilityCode", exportable, "sortOrder")
VALUES ('field-srv92', 'form-srv92', 'attachment', 'file', 'Synthetic attachment', false, 'self_only', false, 0);
CREATE ROLE b25_audit NOLOGIN;
GRANT SELECT (label, "createdAt") ON public."RegistrationFormField" TO b25_audit;
