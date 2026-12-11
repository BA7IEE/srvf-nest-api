ALTER TABLE "ActivityCreationCommandReceipt"
  DROP CONSTRAINT "activity_creation_command_receipt_command_code_check",
  ADD CONSTRAINT "activity_creation_command_receipt_command_code_check"
    CHECK ("commandCode" IN ('create_professional', 'create_emergency', 'clone_activity', 'create_managed_draft'));
