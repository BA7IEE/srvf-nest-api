import { type OrganizationStatus, Prisma } from '@prisma/client';

type LockedOrganization = { code: string | null; status: OrganizationStatus };

/** Keep the target stable from its live read through the membership write. */
export async function lockOrganizationForMembershipWrite(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<LockedOrganization | undefined> {
  const [organization] = await tx.$queryRaw<LockedOrganization[]>(Prisma.sql`
    SELECT "code", "status" FROM "Organization"
    WHERE "id" = ${organizationId} AND "deletedAt" IS NULL FOR SHARE
  `);
  return organization;
}
