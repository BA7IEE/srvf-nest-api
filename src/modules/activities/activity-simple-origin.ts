import { MANAGED_DRAFT_CREATION_COMMAND } from './activity-creation-command';

// Only a server-issued receipt distinguishes "no template" from an older unset selection.
// Session names/codes and client-provided fields are not authoritative for this decision.
export const DIRECT_CREATION = 'create_simple_direct' as const;
export const directCreationReceipt = {
  where: { commandCode: DIRECT_CREATION },
  select: { commandCode: true },
  take: 1,
} as const;

export function hasDirectReceipt(activity: {
  selectedTemplateVersionId: string | null;
  creationCommandReceipts: readonly { commandCode: string }[];
}): boolean {
  return (
    activity.selectedTemplateVersionId === null &&
    activity.creationCommandReceipts?.[0]?.commandCode === DIRECT_CREATION
  );
}

// Creation receipts are unique per activity. This flag never changes the editor or privileges.
export const templateChoiceReceipt = {
  select: { commandCode: true, managedWithoutTemplate: true },
  take: 1,
} as const;

export function skipsImplicitTemplate(activity: {
  selectedTemplateVersionId: string | null;
  creationCommandReceipts: readonly { commandCode: string; managedWithoutTemplate: boolean }[];
}): boolean {
  const receipt = activity.creationCommandReceipts?.[0];
  return (
    hasDirectReceipt(activity) ||
    (activity.selectedTemplateVersionId === null &&
      receipt?.commandCode === MANAGED_DRAFT_CREATION_COMMAND &&
      receipt.managedWithoutTemplate === true)
  );
}
