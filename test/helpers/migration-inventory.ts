import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface MigrationSource {
  readonly name: string;
  readonly sha256: string;
}

interface FrozenSourceCatalog {
  readonly migrations: readonly MigrationSource[];
  readonly catalogs: { readonly base: unknown; readonly supplemental: unknown };
}

export interface MigrationInventory {
  readonly migrations: readonly MigrationSource[];
  readonly names: readonly string[];
  readonly count: number;
}

const checkoutRoot = resolve(__dirname, '../..');
const sha = (value: Buffer) => createHash('sha256').update(value).digest('hex');

export const MILESTONE_MIGRATION = Object.freeze({
  name: '20261117190000_team_join_contribution_milestones',
  sha256: '5c2aae1c4e6d83d8a06989761c52c77c6efaab3bdbec73d9e7b6a79bbaffb39d',
});
const SETTLEMENT_GUARD_MIGRATION = Object.freeze({
  name: '20261120073000_settlement_deferred_correction_guard',
  sha256: '38867d6ba7ebf72a2ca652c064bdbe8ffc674fba8c3b56d292d806cba1183d82',
});
export const RETIRE_LEGACY_ATTENDANCE_MIGRATION = Object.freeze({
  name: '20261205030000_retire_legacy_attendance',
  sha256: 'dfa409411eaa0c4e3d54bc024088ba15379b9857d123f9198ce909010fdf93e5',
});
export const INHERITED_CORRECTION_PROOF_MIGRATION = Object.freeze({
  name: '20261211121000_allow_v2_inherited_time_correction_proof',
  sha256: '7b1f4bf93dee769f5ffc2c1ca5d0cd7589d2051b28334b7d6c5f5ff64eab0a6f',
});
export const HUMAN_ITEM_MIGRATION = Object.freeze({
  name: '20261220004500_isolate_human_correction_items',
  sha256: '8ee6c54a7ed58f4b2e78266ae2b154db4a14a41ce07beb0742996fb1da34065c',
});
export const ACTIVITY_INTENT_MIGRATION = Object.freeze({
  name: '20261230031000_activity_participation_intent_and_recruitment',
  sha256: '8531c41baf0668058049c62bfe9607b0de89b6d8e9fca81315233822221062b2',
});
export const TRUSTED_CORRECTION_REVIEW_MIGRATION = Object.freeze({
  name: '20270101031900_trusted_correction_review',
  sha256: 'c8590597a13a0a1fd57b2ecdf8e8d762dfbbc49473a3833f87dd9e5576d85773',
});
export const ACTIVITY_INITIATION_MODE_MIGRATION = Object.freeze({
  name: '20270101133500_activity_initiation_mode',
  sha256: 'ca0c41fd98023ebe2d7c9cd1ba84394d7ed0cf5aea6d3631bf8965acad9c2f09',
});
const successors: readonly MigrationSource[] = Object.freeze([
  MILESTONE_MIGRATION,
  SETTLEMENT_GUARD_MIGRATION,
  {
    name: '20261120073100_settlement_correction_proof_lookup',
    sha256: 'c5ba4ff229d717f52ed46d9d2c30585976f08a1196a955f10032629bc2517bd7',
  },
  {
    name: '20261128120000_post_cutover_ordinary_time_root',
    sha256: '9eca78dff9b6ac8dc236788fe5555f1843964b7d93bc65fcd74b0cbcc2118a7b',
  },
  {
    name: '20261129024500_admission_capacity_reservation_for_update',
    sha256: 'c884fc0783f621f7c82203c7fc6ea030211d5190761cfeee609b45b691a2bd36',
  },
  RETIRE_LEGACY_ATTENDANCE_MIGRATION,
  {
    name: '20261207050000_wecom_scan_return',
    sha256: '584f8ca70136582bc37eee527de3c6757000e87fe2f18eec7d838e16b408f103',
  },
  {
    name: '20261211120000_activity_session_level_waitlist',
    sha256: '420dc4755bd90b26130f4fc3d62398320d28f2a1ea00bdfc2c98761247bb591a',
  },
  INHERITED_CORRECTION_PROOF_MIGRATION,
  {
    name: '20261211150000_activity_clone_creation_receipt',
    sha256: '490200cb2b04344da232df2222047fa378d03bfebdfd78b1e90c607058e269c1',
  },
  {
    name: '20261211160000_activity_managed_draft_creation_receipt',
    sha256: 'c5356b44b9aab919377bd0790907936dd3f09ac281dc110aad48e3681da9d907',
  },
  {
    name: '20261214210000_manual_contribution_recognition',
    sha256: 'a674e18096168ae5e010154fbcc9fed0bb1f6ff461ce22a7343a7b9659673a57',
  },
  {
    name: '20261214225000_release_stale_reversal_claim',
    sha256: '0b589f51b7083aa6b79ab3bc58ec972f4061f716e691631c9c2f66f370ad5e62',
  },
  HUMAN_ITEM_MIGRATION,
  {
    name: '20261221120000_simple_direct_creation_receipt',
    sha256: 'a4e776c7a212e2b1d28bbdf261f4feb8acff668784ca34ff88a975385f8211df',
  },
  {
    name: '20261221160000_activity_location_mode',
    sha256: '89f2afe833c0f21fc909000ac908b387e59078596bdef6b8d9e4deb5c8faaded',
  },
  {
    name: '20261222100000_managed_draft_template_choice',
    sha256: 'd5957f32d0420b3937c8cbb0abc74ff3521ac1212cf4941fcb7a6a28db00b2e4',
  },
  {
    name: '20261222113000_activity_department_visibility',
    sha256: '7b4d80ec115c339ffb89a60b212a93ea6213ed378ccecd650d245a8f8ca8ec20',
  },
  {
    name: '20261224120000_member_profile_optional',
    sha256: 'f109bd75568a65785134c2f2e666ef1b139ef299809f84061c438a47b297465a',
  },
  {
    name: '20261224160000_member_login_protection',
    sha256: '469126e7cf0b7eb71f7d937c432a7b82f440a16429d0b4015ecba1e19f82a87c',
  },
  {
    name: '20261225010000_member_profile_revision',
    sha256: 'ecd7b3ac89a856e8b1027991597bf6362246d0ad7128212473113394263c873e',
  },
  {
    name: '20261225020100_position_org_scope',
    sha256: '1f0eb97201011974b20fe5704323d08363bfd35b191d9821ea432d290c6f4763',
  },
  {
    name: '20261225030000_member_account_grant_item',
    sha256: '01a4b0662cc8c7d53604236843483c696f655ae178b4404d286ddc8fb76ccb20',
  },
  ACTIVITY_INTENT_MIGRATION,
  {
    name: '20261231140000_ordinary_settlement_withdrawal',
    sha256: '61668f5967622e4f9d97dc85feb9c1461b49bd2bb66fcd0928edde71e4a1b72b',
  },
  {
    name: '20270101031800_completed_correction_steps',
    sha256: '6c4486a865268530cc08cd0f18bf8ec6548ba7475cf8a42299fc3a9b201f22c8',
  },
  TRUSTED_CORRECTION_REVIEW_MIGRATION,
  ACTIVITY_INITIATION_MODE_MIGRATION,
]);

// This large fixture is runtime data, not a giant inferred TypeScript literal.
// Pin all bytes before parsing; no fields or checks are omitted at runtime.
export function readFrozenMigrationCatalog(): FrozenSourceCatalog {
  const bytes = readFileSync(resolve(__dirname, '../fixtures/r5-ci-source-catalog.json'));
  if (sha(bytes) !== '341f429157b559913cb9ff22ff09e2ff820589b038d9f5f8243dd030677cbaa6')
    throw new Error('R5_CI_SOURCE_CATALOG_BYTES_CHANGED');
  return JSON.parse(bytes.toString('utf8')) as FrozenSourceCatalog;
}

export function reviewedMigrationSources(): readonly MigrationSource[] {
  return [...readFrozenMigrationCatalog().migrations, ...successors];
}

function isMigrationSource(source: unknown): source is MigrationSource {
  return (
    source !== null &&
    typeof source === 'object' &&
    Object.keys(source).sort().join(',') === 'name,sha256' &&
    'name' in source &&
    typeof source.name === 'string' &&
    /^[0-9]{14}_[a-z0-9_]+$/.test(source.name) &&
    'sha256' in source &&
    typeof source.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(source.sha256)
  );
}

export function verifyMigrationInventory(
  checkout: string,
  reviewed: readonly MigrationSource[],
): MigrationInventory {
  const rows: readonly unknown[] = reviewed;
  if (!Array.isArray(reviewed) || reviewed.length === 0)
    throw new Error('MIGRATION_INVENTORY_INVALID');
  const sources: MigrationSource[] = [];
  for (const source of rows) {
    if (
      !isMigrationSource(source) ||
      (sources.length > 0 && sources[sources.length - 1].name >= source.name)
    )
      throw new Error('MIGRATION_INVENTORY_INVALID');
    sources.push(source);
  }

  const directory = resolve(checkout, 'prisma/migrations');
  if (!lstatSync(directory).isDirectory()) throw new Error('MIGRATION_SOURCE_DIRECTORY_INVALID');
  const entries = readdirSync(directory, { withFileTypes: true });
  if (entries.some((entry) => entry.isSymbolicLink()))
    throw new Error('MIGRATION_SOURCE_SYMLINK_REFUSED');
  const names = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (names.length !== sources.length || names.some((name, index) => name !== sources[index].name))
    throw new Error('MIGRATION_SOURCE_SET_CHANGED');
  for (const source of sources) {
    const path = resolve(directory, source.name, 'migration.sql');
    if (!lstatSync(path).isFile()) throw new Error('MIGRATION_SOURCE_FILE_INVALID');
    if (sha(readFileSync(path)) !== source.sha256)
      throw new Error('MIGRATION_SOURCE_CHECKSUM_CHANGED');
  }
  const migrations = Object.freeze(sources.map((source) => Object.freeze({ ...source })));
  return Object.freeze({ migrations, names: Object.freeze(names), count: migrations.length });
}

export function currentMigrationInventory(checkout = checkoutRoot): MigrationInventory {
  return verifyMigrationInventory(checkout, reviewedMigrationSources());
}

export function historicalMigrationSources(
  inventory: MigrationInventory,
  end: string,
): readonly MigrationSource[] {
  const index = inventory.names.indexOf(end);
  if (index < 0) throw new Error('MIGRATION_HISTORICAL_ENDPOINT_MISSING');
  return Object.freeze(inventory.migrations.slice(0, index + 1));
}

if (require.main === module)
  process.stdout.write(JSON.stringify(currentMigrationInventory(process.argv[2] ?? checkoutRoot)));
