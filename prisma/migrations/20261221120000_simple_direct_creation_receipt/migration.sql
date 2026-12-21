-- A direct single-session draft never resolves a template by activity type.
-- Preserve all previous commands. No existing receipt, activity or template is changed.
ALTER TABLE "ActivityCreationCommandReceipt"
  DROP CONSTRAINT "activity_creation_command_receipt_command_code_check",
  ADD CONSTRAINT "activity_creation_command_receipt_command_code_check"
    CHECK ("commandCode" IN ('create_professional', 'create_emergency', 'clone_activity', 'create_managed_draft', 'create_simple_direct'));
