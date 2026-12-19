/** Offline target validation must not load Prisma or initialize a client. */
export const isHumanCorrectionOid = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 4_294_967_295;

export function isHumanCorrectionLaunchIdentity(
  database: string,
  ordinary?: { readonly name: string; readonly oid: number },
): boolean {
  return (
    typeof database === 'string' &&
    /^[a-z][a-z0-9_]{0,62}$/.test(database) &&
    !/^(postgres$|template[01]$|pg_|app_test|app_smoke)/.test(database) &&
    !!ordinary &&
    typeof ordinary.name === 'string' &&
    /^[a-z][a-z0-9_]{0,62}$/.test(ordinary.name) &&
    !/^(postgres$|pg_|r5_)/.test(ordinary.name) &&
    isHumanCorrectionOid(ordinary.oid)
  );
}
