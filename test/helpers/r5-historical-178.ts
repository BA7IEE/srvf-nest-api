import { createHash } from 'node:crypto';
import * as inventory from './migration-inventory';

// Offline Jest fixture only. First verify the complete checkout, then replay
// the exact reviewed prefix for the original 178 assertions and compiler.
export function withHistorical178<T>(compile: () => T): T {
  const migrations = inventory.historicalMigrationSources(
    inventory.currentMigrationInventory(),
    '20261225030000_member_account_grant_item',
  );
  const hash = createHash('sha256').update(JSON.stringify(migrations)).digest('hex');
  if (
    migrations.length !== 178 ||
    hash !== '09feeca76e5414f6f358718851b9f3b0f618ca633f8400df343808c30cc643b9'
  )
    throw new Error('Unexpected historical 178 inventory');
  const historical = jest.spyOn(inventory, 'currentMigrationInventory').mockReturnValue({
    names: migrations.map((migration) => migration.name),
    count: migrations.length,
    migrations,
  });
  try {
    return compile();
  } finally {
    historical.mockRestore();
  }
}
