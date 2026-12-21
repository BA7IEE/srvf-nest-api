-- Earlier managed drafts stay on their original resolution path.
-- Only a new managed creation receipt can record that no template was chosen.
ALTER TABLE "ActivityCreationCommandReceipt"
  ADD COLUMN "managedWithoutTemplate" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "managed_draft_without_template_command_check"
    CHECK (NOT "managedWithoutTemplate" OR "commandCode" = 'create_managed_draft');
