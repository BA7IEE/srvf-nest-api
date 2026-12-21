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
