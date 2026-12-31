// The reader has already checked the current activity, run, version and seal.
export function withdrawalProjection(input: {
  status: string;
  submitted: { id: string; statusCode: string; contributionRegimeCode: string } | null;
  ownerCanSubmit: boolean;
  receiptVersionId: string | null;
  source: 'ordinary' | 'classified' | 'unknown' | 'correction';
}) {
  const { submitted, status, receiptVersionId } = input;
  if (!submitted || submitted.contributionRegimeCode !== 'legacy') return {};
  if (
    status === 'drafting' &&
    submitted.statusCode === 'voided' &&
    receiptVersionId === submitted.id
  )
    return { withdrawnVersionId: submitted.id };
  if (
    status === 'pending_first_review' &&
    submitted.statusCode === 'submitted' &&
    input.ownerCanSubmit &&
    input.source === 'ordinary' &&
    receiptVersionId === null
  )
    return { withdrawableVersionId: submitted.id };
  return {};
}
