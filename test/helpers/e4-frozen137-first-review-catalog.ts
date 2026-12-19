import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

// Test-only profile for the frozen137 catalog (the body remains through142).
// This R5 candidate requires its frozen typed-row body. Never infer a pin from the database.
const CURRENT_CATALOG_SHA256 = '26c3575ed5689977a3b4dac4ef82acd570bff43e2414b823a3a22de1244810f6';
const CURRENT_NATIVE_GUARD = "pg_catalog.md5(guard_proc.prosrc)='12984e15ef4ca925e19670455fb5b635'";
const HISTORICAL_NATIVE_GUARD =
  "pg_catalog.md5(guard_proc.prosrc)='fa428e2eb3e733f770cbb31c15dd4720'";
const CURRENT_COMPLETE = "pg_catalog.md5(complete_proc.prosrc)='c4c72bdbfea98e22de65fef16c723b57'";
const FROZEN_COMPLETE = "pg_catalog.md5(complete_proc.prosrc)='21fe9ecf6df989a3f8fa5878df40b93c'";

export function frozen137FirstReviewCatalogQuery(query: Prisma.Sql): Prisma.Sql {
  if (
    query.values.length !== 0 ||
    query.sql.split(CURRENT_COMPLETE).length !== 2 ||
    createHash('sha256').update(query.sql).digest('hex') !== CURRENT_CATALOG_SHA256
  )
    throw new Error('Frozen137 first-review catalog query scope refused');
  return Prisma.raw(
    query.sql
      .replace(CURRENT_COMPLETE, FROZEN_COMPLETE)
      .replace(CURRENT_NATIVE_GUARD, HISTORICAL_NATIVE_GUARD),
  );
}

/** Only historical catalog-mutant groups use this profile. Actual proof reads
 * and PostgreSQL results pass through; writes and other SQL refuse. */
export function frozen137FirstReviewCatalogTx(
  tx: Prisma.TransactionClient,
): Prisma.TransactionClient {
  const proof = new Proxy(tx.activitySettlementContributionRevision, {
    get(target, key) {
      if (key !== 'findFirst') throw new Error('Frozen137 first-review proof read scope refused');
      return target.findFirst.bind(target);
    },
  });
  return new Proxy(tx, {
    get(target, key) {
      if (key === 'activitySettlementContributionRevision') return proof;
      if (key !== '$queryRaw') throw new Error('Frozen137 first-review client scope refused');
      return (parts: TemplateStringsArray, ...values: unknown[]) => {
        if (!Array.isArray(parts) || !Array.isArray(parts.raw))
          throw new Error('Frozen137 first-review query tag scope refused');
        return target.$queryRaw(frozen137FirstReviewCatalogQuery(Prisma.sql(parts, ...values)));
      };
    },
  });
}
