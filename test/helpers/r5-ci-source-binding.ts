import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isHumanCorrectionLaunchIdentity } from '../../src/modules/activities/human-correction-launch-identity';
import type { HumanCorrectionInstalledConnection } from '../../src/modules/activities/human-correction-trusted-connection';
import { HUMAN_CORRECTION_BASE_CATALOG_SQL } from '../../src/modules/activities/human-correction-trusted-catalog';
import {
  ACTIVITY_INTENT_MIGRATION,
  TRUSTED_CORRECTION_REVIEW_MIGRATION,
  currentMigrationInventory,
  type MigrationSource,
  INHERITED_CORRECTION_PROOF_MIGRATION,
  MILESTONE_MIGRATION,
  RETIRE_LEGACY_ATTENDANCE_MIGRATION,
  readFrozenMigrationCatalog as sourceCatalog,
} from './migration-inventory';

export const R5_CI_DATABASE = 'app_test_r5_setmat_20261029_q1';
export const R5_CI_ROLES = Object.freeze({
  owner: 'r5_boundary_owner_h7c6',
  caller: 'r5_boundary_caller_h7c6',
  writer: 'r5_mat_writer_20261029_q1',
  trusted: 'r5_human_queue_login_20261030_q1',
  untrusted: 'r5_untrusted_caller_login_20261030_q1',
});
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
type Catalog = HumanCorrectionInstalledConnection['source']['baseCatalog'];
export const r5CiMigrationSources = (checkout = process.cwd()) =>
  currentMigrationInventory(checkout).migrations;

// The failed-batch release is trigger-only and cannot be invoked by the runtime.
// Derive the exact new entry from the reviewed migration. Keep every frozen pin.
function reversalReleaseSource(checkout: string) {
  const name = '20261214225000_release_stale_reversal_claim';
  const source = r5CiMigrationSources(checkout).find((m) => m.name === name);
  const sql = readFileSync(resolve(checkout, 'prisma/migrations', name, 'migration.sql'), 'utf8');
  if (!source || sha(sql) !== source.sha256) throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const matches = [
    ...sql.matchAll(
      /CREATE FUNCTION public\.release_voided_v2_reversal_claims\(\) RETURNS trigger\nLANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS \$\$([\s\S]*?)\$\$;/g,
    ),
  ];
  if (matches.length !== 1) throw new Error('R5_CI_RELEASE_GUARD_SOURCE_SHAPE');
  return {
    signature: 'public.release_voided_v2_reversal_claims()',
    owner: 'postgres',
    language: 'plpgsql',
    kind: 'f',
    definer: true,
    config: ['search_path=pg_catalog, pg_temp'],
    acl: '{postgres=X/postgres}',
    volatility: 'v',
    strict: false,
    leakproof: false,
    parallel: 'u',
    set: false,
    returnType: 'trigger',
    argNames: null,
    argModes: null,
    allArgTypes: null,
    defaults: '',
    bodyHash: sha(matches[0][1]),
    sqlBody: null,
  };
}

// Both collectors cover every public function, including this invoker trigger on
// a table outside the correction set. Preserve the exact prosrc bytes, including
// both newlines. No ACL or function-local settings are declared in this migration.
function profileRevisionSource(checkout: string, source: MigrationSource) {
  const sql = readFileSync(
    resolve(checkout, 'prisma/migrations', source.name, 'migration.sql'),
    'utf8',
  );
  if (sha(sql) !== source.sha256) throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const matches = [
    ...sql.matchAll(
      /^CREATE FUNCTION srvf_advance_member_profile_revision\(\) RETURNS TRIGGER\nLANGUAGE plpgsql AS \$\$([\s\S]*?)\$\$;$/gm,
    ),
  ];
  if (matches.length !== 1) throw new Error('R5_CI_PROFILE_REVISION_SOURCE_SHAPE');
  return {
    signature: 'public.srvf_advance_member_profile_revision()',
    owner: 'postgres',
    language: 'plpgsql',
    kind: 'f',
    definer: false,
    config: null,
    acl: null,
    volatility: 'v',
    strict: false,
    leakproof: false,
    parallel: 'u',
    set: false,
    returnType: 'trigger',
    argNames: null,
    argModes: null,
    allArgTypes: null,
    defaults: '',
    bodyHash: sha(matches[0][1]),
    sqlBody: null,
  };
}

// Both collectors include every public function. Derive this one from the
// verified migration only, never from a live catalog or an observed CI result.
function withdrawalGuardSource(checkout: string, source: MigrationSource) {
  if (
    source.name !== '20261231140000_ordinary_settlement_withdrawal' ||
    source.sha256 !== '61668f5967622e4f9d97dc85feb9c1461b49bd2bb66fcd0928edde71e4a1b72b'
  )
    throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const sql = readFileSync(
    resolve(checkout, 'prisma/migrations', source.name, 'migration.sql'),
    'utf8',
  );
  if (sha(sql) !== source.sha256) throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const matches = [
    ...sql.matchAll(
      /^CREATE FUNCTION aswr_immutable\(\) RETURNS trigger LANGUAGE plpgsql AS \$\$([\s\S]*?)\$\$;$/gm,
    ),
  ];
  if (matches.length !== 1) throw new Error('R5_CI_WITHDRAWAL_SOURCE_SHAPE');
  return invokerTrigger('public.aswr_immutable()', matches[0][1]);
}

function invokerTrigger(signature: string, body: string) {
  return {
    signature,
    owner: 'postgres',
    language: 'plpgsql',
    kind: 'f',
    definer: false,
    config: null,
    acl: null,
    volatility: 'v',
    strict: false,
    leakproof: false,
    parallel: 'u',
    set: false,
    returnType: 'trigger',
    argNames: null,
    argModes: null,
    allArgTypes: null,
    defaults: '',
    bodyHash: sha(body),
    sqlBody: null,
  };
}

// Both public-function collectors include these invoker triggers. The step table
// itself is outside their fixed relation sets. Do not derive pins from a live DB.
function correctionStepGuards(checkout: string, source: MigrationSource) {
  if (
    source.name !== '20270101031800_completed_correction_steps' ||
    source.sha256 !== '6c4486a865268530cc08cd0f18bf8ec6548ba7475cf8a42299fc3a9b201f22c8'
  )
    throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const bytes = readFileSync(resolve(checkout, 'prisma/migrations', source.name, 'migration.sql'));
  if (sha(bytes) !== source.sha256) throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const matches = [
    ...bytes
      .toString('utf8')
      .matchAll(
        /^CREATE FUNCTION (\w+)\(\) RETURNS trigger LANGUAGE plpgsql AS \$\$([\s\S]*?)\$\$;$/gm,
      ),
  ];
  if (
    matches.length !== 2 ||
    matches[0][1] !== 'check_correction_step_anchor' ||
    matches[1][1] !== 'deny_correction_step_mutation'
  )
    throw new Error('R5_CI_CORRECTION_STEP_SOURCE_SHAPE');
  return [
    {
      previous: 'public.attendance_punch_event_append_only_guard()',
      next: 'public.cleanup_correction_pending_segment(text,text)',
      guard: invokerTrigger('public.check_correction_step_anchor()', matches[0][2]),
    },
    {
      previous: 'public.d7_2_reject_mutation()',
      next: 'public.e4_assert_complete(text,boolean)',
      guard: invokerTrigger('public.deny_correction_step_mutation()', matches[1][2]),
    },
  ];
}

// Only the isolated authenticated profile can project the reviewed executor.
// Ordinary and historical installations cannot opt into it by changing a name.
const reviewExecutor = 'r5_review_executor_20270101';
function trustedReviewSource(checkout: string, source: MigrationSource) {
  if (
    source.name !== TRUSTED_CORRECTION_REVIEW_MIGRATION.name ||
    source.sha256 !== TRUSTED_CORRECTION_REVIEW_MIGRATION.sha256
  )
    throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const bytes = readFileSync(resolve(checkout, 'prisma/migrations', source.name, 'migration.sql'));
  if (sha(bytes) !== source.sha256) throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const parts = bytes.toString('utf8').split('$review$');
  if (parts.length !== 3 || !parts[1]) throw new Error('R5_CI_REVIEW_SOURCE_SHAPE');
  return {
    signature: 'public.r5_review_completed(text,text,text,text,jsonb)',
    owner: reviewExecutor,
    language: 'plpgsql',
    kind: 'f',
    definer: true,
    config: ['search_path=pg_catalog, public, pg_temp'],
    acl: `{${reviewExecutor}=X/${reviewExecutor},${R5_CI_ROLES.trusted}=X/${reviewExecutor}}`,
    volatility: 'v',
    strict: false,
    leakproof: false,
    parallel: 'u',
    set: false,
    returnType: 'jsonb',
    argNames: ['op', 'target_id', 'login_id', 'person_id', 'evidence'],
    argModes: null,
    allArgTypes: null,
    defaults: 'op text, target_id text, login_id text, person_id text, evidence jsonb',
    bodyHash: sha(parts[1]),
    sqlBody: null,
  };
}

// Only User and AttendanceCorrectionRequest occur in the frozen relation list.
// Preserve the existing materializer's per-column grant, including its position.
function projectReviewColumns(tables: SourceTable[]) {
  for (const [name, fields] of [
    ['User', ['id', 'memberId', 'status', 'deletedAt']],
    [
      'AttendanceCorrectionRequest',
      [
        'id',
        'version',
        'baseClosureRevision',
        'statusCode',
        'requestHash',
        'submittedByUserId',
        'reviewedByUserId',
        'reviewedAt',
        'reviewNote',
      ],
    ],
  ] as const) {
    const table = tables.find((row) => row.name === name);
    if (table?.owner !== 'postgres') throw new Error('R5_CI_REVIEW_SOURCE_TABLE');
    for (const field of fields) {
      const column = table.columns.find((row) => row.name === field);
      const prior = name === 'AttendanceCorrectionRequest' && field === 'id';
      const previous = prior ? `{${R5_CI_ROLES.writer}=w/postgres}` : null;
      if (!column || column.acl !== previous) throw new Error('R5_CI_REVIEW_SOURCE_COLUMN');
      const prefix = previous ? previous.slice(0, -1) + ',' : '{';
      column.acl = `${prefix}${reviewExecutor}=${field === 'id' ? 'rw' : 'r'}/postgres}`;
    }
  }
}

/** Exact additive source overlay. The original 155-migration catalog remains
 * byte-pinned. Expected guard definitions come only from the separately pinned
 * migration, never a target database or a relaxed catalog comparison. */
function milestoneFunctions(checkout: string) {
  const sql = readFileSync(
    resolve(checkout, 'prisma/migrations', MILESTONE_MIGRATION.name, 'migration.sql'),
    'utf8',
  );
  if (sha(sql) !== MILESTONE_MIGRATION.sha256) throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  return [
    'team_join_milestone_immutable',
    'team_join_milestone_insert_guard',
    'team_join_notice_protocol_immutable',
  ].map((name) => {
    const definition = new RegExp(
      `CREATE FUNCTION public\\.${name}\\(\\) RETURNS trigger\\n` +
        'LANGUAGE plpgsql SET search_path = pg_catalog AS \\$\\$([\\s\\S]*?)\\$\\$;',
      'g',
    );
    const matches = [...sql.matchAll(definition)];
    if (matches.length !== 1) throw new Error('R5_CI_MILESTONE_FUNCTION_SOURCE_SHAPE');
    return {
      signature: `public.${name}()`,
      owner: R5_CI_ROLES.owner,
      language: 'plpgsql',
      kind: 'f',
      definer: false,
      config: ['search_path=pg_catalog'],
      acl: `{${R5_CI_ROLES.owner}=X/${R5_CI_ROLES.owner}}`,
      volatility: 'v',
      strict: false,
      leakproof: false,
      parallel: 'u',
      set: false,
      returnType: 'trigger',
      argNames: null,
      argModes: null,
      allArgTypes: null,
      defaults: '',
      bodyHash: sha(matches[0][1]),
      sqlBody: null,
    };
  });
}
/** Successor 20261128120000 is pinned independently of the frozen 155-row
 * catalog. Expected bodies and the new proof function come only from that
 * migration, never a target database. */
const ORDINARY_TIME_ROOT_MIGRATION = Object.freeze({
  name: '20261128120000_post_cutover_ordinary_time_root',
  sha256: '9eca78dff9b6ac8dc236788fe5555f1843964b7d93bc65fcd74b0cbcc2118a7b',
});
const ORDINARY_TIME_ROOT_PREVIOUS_BODY_HASHES = Object.freeze([
  [
    'public.ptl_entry_insert_guard()',
    '04443867f13408e2fd45d56d9543788024ab24839649814d6d42c3335d7df16f',
  ],
  [
    'public.ptl_manifest_insert_guard()',
    '80a613975d2999699ee75688541424fc74c8aee8d0cc06885539060e8509e0f5',
  ],
  [
    'public.astr_receipt_complete_guard()',
    'b4f874b7fe90738bac9df353e0c0fbaa20e3cbc1090d025b643591e6332cae67',
  ],
  [
    'public.astr_parent_anchor_guard()',
    '0f19d6f211e03df5cd48db5573fa03fce857a52bcc07ab93bd1926818559a6bc',
  ],
] as const);
function ordinaryTimeRootSource(checkout: string) {
  const sql = readFileSync(
    resolve(checkout, 'prisma/migrations', ORDINARY_TIME_ROOT_MIGRATION.name, 'migration.sql'),
    'utf8',
  );
  if (sha(sql) !== ORDINARY_TIME_ROOT_MIGRATION.sha256)
    throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const capture = (name: string, pattern: RegExp) => {
    const matches = [...sql.matchAll(pattern)];
    if (matches.length !== 1) throw new Error('R5_CI_ORDINARY_ROOT_FUNCTION_SOURCE_SHAPE');
    return sha(matches[0][1]);
  };
  const replacement = (name: string) =>
    capture(
      name,
      new RegExp(
        `CREATE OR REPLACE FUNCTION ${name}\\(\\) RETURNS trigger LANGUAGE plpgsql AS \\$\\$([\\s\\S]*?)\\$\\$;`,
        'g',
      ),
    );
  const bodyHash = capture(
    'astr_ordinary_root_allowed',
    /CREATE FUNCTION astr_ordinary_root_allowed\(activity_id TEXT, version_id TEXT, actor_id TEXT\)\nRETURNS BOOLEAN LANGUAGE sql STABLE AS \$\$([\s\S]*?)\$\$;/g,
  );
  return {
    replacements: ORDINARY_TIME_ROOT_PREVIOUS_BODY_HASHES.map(([signature, previous]) => [
      signature,
      previous,
      replacement(signature.slice('public.'.length, -2)),
    ]),
    addition: {
      signature: 'public.astr_ordinary_root_allowed(text,text,text)',
      owner: 'postgres',
      language: 'sql',
      kind: 'f',
      definer: false,
      config: null,
      acl: null,
      volatility: 's',
      strict: false,
      leakproof: false,
      parallel: 'u',
      set: false,
      returnType: 'boolean',
      argNames: ['activity_id', 'version_id', 'actor_id'],
      argModes: null,
      allArgTypes: null,
      defaults: 'activity_id text, version_id text, actor_id text',
      bodyHash,
      sqlBody: null,
    },
  };
}

const RETIREMENT_PREVIOUS_BODY_HASHES = [
  ['csar_insert_guard_fn', '3a0fe2b09b4667171e49bb6d31606dc06aa066cc8151f8a7ead9454603eb7793'],
  ['cslsa_insert_guard_fn', '3d4b40f3bbc885c01e367c14b78fae846b1e9ce6cd112e23edde8e1e5fb31263'],
  ['cscr_insert_guard_fn', '63a037a6929ec6c528e22abd7de8bdaec515a99710696df7a54191466a2ff9d5'],
] as const;

function retirementBodies(checkout: string) {
  const migration = RETIRE_LEGACY_ATTENDANCE_MIGRATION;
  const sql = readFileSync(
    resolve(checkout, 'prisma/migrations', migration.name, 'migration.sql'),
    'utf8',
  );
  if (sha(sql) !== migration.sha256) throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  return RETIREMENT_PREVIOUS_BODY_HASHES.map(([name, previous]) => {
    const definer = name !== 'cslsa_insert_guard_fn';
    const security = definer
      ? ' SECURITY DEFINER\nSET search_path = pg_catalog, public, pg_temp'
      : '';
    const definition = new RegExp(
      String.raw`CREATE OR REPLACE FUNCTION public\.${name}\(\)\nRETURNS trigger LANGUAGE plpgsql${security} AS \$\$([\s\S]*?)\$\$;`,
      'g',
    );
    const matches = [...sql.matchAll(definition)];
    if (matches.length !== 1) throw new Error('R5_CI_RETIREMENT_FUNCTION_SOURCE_SHAPE');
    return { signature: `public.${name}()`, previous, replacement: sha(matches[0][1]), definer };
  });
}

function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (
    value &&
    typeof value === 'object' &&
    Object.prototype.toString.call(value) === '[object Object]'
  )
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(Reflect.get(value, key))}`)
      .join(',')}}`;
  throw new Error('R5_CI_NON_CANONICAL_SOURCE');
}

/* Project only the reviewed successor's index changes into the frozen base. */
function applyInheritedCorrectionProofIndexes(
  catalog: Record<string, unknown>,
  checkout: string,
): void {
  const migration = INHERITED_CORRECTION_PROOF_MIGRATION;
  const sql = readFileSync(
    resolve(checkout, 'prisma/migrations', migration.name, 'migration.sql'),
    'utf8',
  );
  if (sha(sql) !== migration.sha256) throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');

  const additions = [
    ...sql.matchAll(
      /^CREATE INDEX "(ptcm_source_proof_idx)"\n {2}ON ("ParticipationTimeCorrectionManifest") \(("sourceProofId")\);$/gm,
    ),
  ];
  const removals = [
    ...sql.matchAll(/^DROP INDEX "(ptcm_source_proof_(?:anchor_key|key))";$/gm),
  ].map((match) => match[1]);
  if (additions.length !== 1 || removals.length !== 2 || new Set(removals).size !== 2) {
    throw new Error('R5_CI_CORRECTION_PROOF_INDEX_SOURCE_SHAPE');
  }

  const [, name, tableName, column] = additions[0];
  const tables = catalog.tables as { name: string; indexes: Record<string, unknown>[] }[];
  const manifest = tables.filter((table) => table.name === tableName.slice(1, -1));
  if (manifest.length !== 1) throw new Error('R5_CI_CORRECTION_PROOF_CATALOG_SOURCE_SHAPE');
  const [table] = manifest;
  const start = table.indexes.findIndex((index) => index.name === 'ptcm_source_proof_anchor_key');
  const priorColumns = [
    '"sourceProofId", "rootManifestId", "activityId", "settlementRunId", "sourceProofHash"',
    column,
  ];
  const priorNames = ['ptcm_source_proof_anchor_key', 'ptcm_source_proof_key'];
  const flags = {
    expression: null,
    predicate: null,
    live: true,
    ready: true,
    valid: true,
  };
  if (
    start < 0 ||
    table.indexes.some((index) => index.name === name) ||
    priorNames.some(
      (priorName, index) =>
        !table.indexes[start + index] ||
        canonical(table.indexes[start + index]) !==
          canonical({
            ...flags,
            definition: `CREATE UNIQUE INDEX ${priorName} ON public.${tableName} USING btree (${priorColumns[index]})`,
            name: priorName,
            unique: true,
          }),
    )
  ) {
    throw new Error('R5_CI_CORRECTION_PROOF_CATALOG_SOURCE_SHAPE');
  }
  table.indexes.splice(start, removals.length, {
    ...flags,
    definition: `CREATE INDEX ${name} ON public.${tableName} USING btree (${column})`,
    name,
    unique: false,
  });
}

export interface R5CiInstanceIdentity {
  readonly database: string;
  readonly databaseOid: number;
  readonly cluster: string;
  readonly roles: Readonly<Record<string, number>>;
}

type SourceTable = {
  name: string;
  owner: string;
  acl: string | null;
  columns: {
    acl: string | null;
    name: string;
    number: number;
    type: string;
    typmod: number;
    collation: string;
    default: string | null;
    notNull: boolean;
    identity: string;
    generated: string;
  }[];
  constraints: { name: string; definition: string }[];
  indexes: { name: string; definition: string }[];
};

/** The checksum-pinned activity_location_mode migration adds these columns.
 * The frozen catalogs deliberately track Activity and ActivitySession separately.
 * Do not take expected column metadata from the database under verification. */
function projectActivityLocations(tables: SourceTable[], target: 'Activity' | 'ActivitySession') {
  const columns = tables.find((row) => row.name === target)?.columns;
  const activity = target === 'Activity';
  const last = columns?.at(-1);
  if (
    !columns ||
    last?.name !== (activity ? 'currentContributionPolicySelectionRevisionId' : 'sortOrder') ||
    last.number !== (activity ? 75 : 31)
  )
    throw new Error('R5_ACTIVITY_LOCATION_SOURCE_SHAPE');
  const column = { acl: null, identity: '', generated: '', typmod: -1 };
  if (activity) {
    columns.push({
      ...column,
      number: 76,
      name: 'isOnline',
      type: 'boolean',
      notNull: true,
      collation: '-',
      default: 'false',
    });
  }
  columns.push({
    ...column,
    number: activity ? 77 : 32,
    name: 'locationSupplement',
    type: 'text',
    notNull: false,
    collation: '"default"',
    default: null,
  });
}

/** Migration 179 only changes Activity in the protected catalogs. Reproduce
 * pg_get_constraintdef(..., false) from the pinned text, never from the target. */
function projectActivityIntent(tables: SourceTable[], checkout: string, source: MigrationSource) {
  const { name, sha256 } = ACTIVITY_INTENT_MIGRATION;
  if (source.name !== name || source.sha256 !== sha256)
    throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const sql = readFileSync(resolve(checkout, 'prisma/migrations', name, 'migration.sql'), 'utf8');
  const parts = sql.split('$shape$');
  if (sha(sql) !== sha256 || parts.length !== 3 || parts[1].includes("'"))
    throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  const table = tables.find((entry) => entry.name === 'Activity');
  const last = table?.columns.at(-1);
  if (table?.columns.length !== 75 || last?.number !== 77 || last.name !== 'locationSupplement')
    throw new Error('R5_ACTIVITY_INTENT_SOURCE_SHAPE');
  const at = table.constraints.findIndex((c) => c.name === 'activity_registration_mode_code_check');
  if (table.constraints[at - 1]?.name !== 'activity_metric_selection_shape_check')
    throw new Error('R5_ACTIVITY_INTENT_SOURCE_SHAPE');
  table.columns.push({
    number: 78,
    name: 'ownerParticipationIntent',
    type: 'jsonb',
    typmod: -1,
    notNull: false,
    default: null,
    collation: '-',
    generated: '',
    identity: '',
    acl: null,
  });
  const constraint = {
    name: 'activity_owner_participation_intent_check',
    type: 'c',
    validated: true,
    deferrable: false,
    initiallyDeferred: false,
    definition: `CHECK ((("ownerParticipationIntent" IS NULL) OR (jsonb_path_match("ownerParticipationIntent", ('${parts[1]}'::text)::jsonpath, '{}'::jsonb, true) IS TRUE)))`,
  };
  table.constraints.splice(at, 0, constraint);
}

/** 20261222113000 changes only this constraint in the frozen Activity catalog.
 * The migration bytes are verified by r5CiMigrationSources before this projection. */
function projectDepartmentVisibility(tables: SourceTable[]) {
  const checks = tables
    .find((table) => table.name === 'Activity')
    ?.constraints.filter((entry) => entry.name === 'activity_visibility_code_check');
  const original = `CHECK ((("visibilityCode" IS NULL) OR ("visibilityCode" = ANY (ARRAY['internal'::text, 'invitation'::text]))))`;
  if (checks?.length !== 1 || checks[0].definition !== original)
    throw new Error('R5_ACTIVITY_VISIBILITY_SOURCE_CHANGED');
  checks[0].definition = `CHECK ((("visibilityCode" IS NULL) OR ("visibilityCode" = ANY (ARRAY['internal'::text, 'department'::text, 'invitation'::text]))))`;
}

/** Migration 169 leaves the ordinary queue in place and moves the exact
 * column capability, including the per-column ACLs, to the protected item. */
function projectHumanItems(tables: SourceTable[]) {
  const old = tables.find((t) => t.name === 'ActivityBatchJobItem');
  if (
    !old ||
    old.columns.length !== 13 ||
    old.columns.some((c) => !c.acl?.startsWith('{' + R5_CI_ROLES.trusted + '='))
  )
    throw new Error('R5_ITEM_COLUMN_SOURCE_CHANGED');
  const table = JSON.parse(
    JSON.stringify(old)
      .replaceAll('ActivityBatchJobItem', 'HumanCorrectionJobItem')
      .replaceAll('activity_batch_job_item_', 'human_correction_job_item_'),
  ) as SourceTable;
  table.acl = '{postgres=arwdDxt/postgres}';
  for (const key of table.constraints) {
    if (key.name === 'HumanCorrectionJobItem_jobId_fkey')
      key.definition = key.definition.replace('ON UPDATE CASCADE', 'ON UPDATE RESTRICT');
    if (key.name === 'human_correction_job_item_key_check')
      key.definition = `CHECK (("itemKey" = 'human-correction-commit:v2'::text))`;
  }
  const [primary, job] = table.indexes;
  if (!primary || !job || job.name !== 'human_correction_job_item_job_key_key')
    throw new Error('R5_ITEM_INDEX_SOURCE_CHANGED');
  job.name = 'human_correction_job_item_job_key';
  job.definition =
    'CREATE UNIQUE INDEX human_correction_job_item_job_key ON public."HumanCorrectionJobItem" USING btree ("jobId")';
  table.indexes = [primary, job];
  for (const column of old.columns) column.acl = null;
  tables.push(table);
}

/** One explicit launch ACL model. No caller-supplied SQL, column list or ACL.
 * Redundant per-column rights and explicit duplicate public USAGE are removed
 * under separate operator control before matching this exact catalog. */
function projectOrdinaryAccess(tables: SourceTable[], login: string) {
  for (const t of tables) {
    if (t.name === 'HumanCorrectionJobItem') continue;
    const acl = t.acl ?? '{postgres=arwdDxt/postgres}';
    if (!acl.endsWith('}') || acl.includes(',' + login + '='))
      throw new Error('R5_ORDINARY_SOURCE_CHANGED');
    t.acl = acl.slice(0, -1) + ',' + login + '=arwd/' + t.owner + '}';
  }
}

export type R5LaunchIdentity = R5CiInstanceIdentity & {
  readonly ordinaryRole: { readonly name: string; readonly oid: number };
  readonly approvalReference: string;
};
function validateLaunch(identity: R5LaunchIdentity) {
  if (
    !isHumanCorrectionLaunchIdentity(identity.database, identity.ordinaryRole) ||
    Object.keys(identity.ordinaryRole).sort().join(',') !== 'name,oid' ||
    Object.values(identity.roles).includes(identity.ordinaryRole.oid) ||
    typeof identity.approvalReference !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]{1,127}$/.test(identity.approvalReference) ||
    identity.approvalReference === 'disposable-ci-authentication-only'
  )
    throw new Error('R5_LAUNCH_IDENTITY_REJECTED');
}

export function r5LaunchSourceBinding(identity: R5LaunchIdentity, checkout = process.cwd()) {
  validateLaunch(identity);
  return compileBinding(identity, checkout, identity.ordinaryRole.name);
}

/** Installed 173 and 175 share one historical catalog, before the profile trigger.
 * No DDL or installation mode for this earlier target is exposed. */
export function correctionPredecessor175(identity: R5LaunchIdentity) {
  validateLaunch(identity);
  const { base, supplemental, catalogSha256, bodySha256 } = compileBinding(
    identity,
    process.cwd(),
    identity.ordinaryRole.name,
    '175',
  );
  return { base, supplemental, catalogSha256, bodySha256 };
}

/** For checking the predecessor only. Never return installable 169 SQL or
 * make the runtime/first-install target selectable by the caller. */
export function correctionPredecessor169(identity: R5LaunchIdentity) {
  validateLaunch(identity);
  const { base, supplemental, catalogSha256, bodySha256 } = compileBinding(
    identity,
    process.cwd(),
    identity.ordinaryRole.name,
    '169',
  );
  return { base, supplemental, catalogSha256, bodySha256 };
}

/** Only independently captured instance identities are variable. No target
 * catalog, body or ACL can be supplied as an expected definition. */
export function r5CiSourceBinding(identity: R5CiInstanceIdentity, checkout = process.cwd()) {
  if (identity.database !== R5_CI_DATABASE) throw new Error('R5_CI_INSTANCE_IDENTITY_REJECTED');
  return compileBinding(identity, checkout, null);
}

function compileBinding(
  identity: R5CiInstanceIdentity,
  checkout: string,
  ordinaryLogin: string | null,
  revision: 'current' | '169' | '175' = 'current',
) {
  const source = sourceCatalog();
  if (
    typeof identity.cluster !== 'string' ||
    identity.databaseOid > 4294967295 ||
    Object.keys(identity.roles).sort().join(',') !== Object.values(R5_CI_ROLES).sort().join(',') ||
    Object.values(identity.roles).some((oid) => oid > 4294967295) ||
    !/^[1-9][0-9]{0,19}$/.test(identity.cluster) ||
    !Number.isSafeInteger(identity.databaseOid) ||
    identity.databaseOid < 1 ||
    Object.values(R5_CI_ROLES).some(
      (name) => !Number.isSafeInteger(identity.roles[name]) || identity.roles[name] < 1,
    ) ||
    new Set(Object.values(identity.roles)).size !== 5
  )
    throw new Error('R5_CI_INSTANCE_IDENTITY_REJECTED');
  let sources: readonly MigrationSource[];
  try {
    sources = r5CiMigrationSources(checkout);
  } catch {
    throw new Error('R5_CI_MIGRATION_SOURCE_CHANGED');
  }
  // The historical 169 predecessor and the separately verified 173 prefix both
  // predate this function. The current inventory verifies every file before lookup.
  const profileRevision = sources.find((m) => m.name === '20261225010000_member_profile_revision');
  const additions = [
    reversalReleaseSource(checkout),
    ...(revision === 'current' && profileRevision
      ? [profileRevisionSource(checkout, profileRevision)]
      : []),
    ...milestoneFunctions(checkout),
  ];
  const withdrawal =
    revision === 'current' && sources[179] ? withdrawalGuardSource(checkout, sources[179]) : null;
  // This extension is approved for the disposable CI identity only. Launch and
  // predecessor receipts stay on their own reviewed definitions.
  const steps =
    revision === 'current' && ordinaryLogin === null && sources[180]
      ? correctionStepGuards(checkout, sources[180])
      : [];
  const review =
    revision === 'current' && ordinaryLogin === null && sources[181]
      ? trustedReviewSource(checkout, sources[181])
      : null;
  const retired = retirementBodies(checkout);
  // Both catalogs include these functions. The verified successor migrations change
  // only their bodies; preserve each frozen owner, ACL, invoker mode and search path.
  const link = (input: unknown, includeCorrectionProofIndexes = false): Catalog => {
    const catalog = JSON.parse(JSON.stringify(input)) as Record<string, unknown>;
    if (catalog.database !== 'CI_INSTANCE_DATABASE_NAME' || catalog.databaseOid !== 0)
      throw new Error('R5_CI_SOURCE_IDENTITY_PLACEHOLDER_CHANGED');
    catalog.database = identity.database;
    catalog.databaseOid = identity.databaseOid;
    const tables = catalog.tables as SourceTable[];
    if (includeCorrectionProofIndexes) {
      applyInheritedCorrectionProofIndexes(catalog, checkout);
    } else projectHumanItems(tables);
    if (revision === 'current' || revision === '175') {
      if (includeCorrectionProofIndexes) projectDepartmentVisibility(tables);
      projectActivityLocations(
        tables,
        includeCorrectionProofIndexes ? 'Activity' : 'ActivitySession',
      );
    }
    if (includeCorrectionProofIndexes && revision === 'current' && sources[178])
      projectActivityIntent(tables, checkout, sources[178]);
    if (review && includeCorrectionProofIndexes) projectReviewColumns(tables);
    if (ordinaryLogin) projectOrdinaryAccess(tables, ordinaryLogin);
    const functions = catalog.functions as Record<string, unknown>[];
    for (const [signature, previous, replacement] of [
      [
        'public.e4_assert_complete(text,boolean)',
        'e563d10a93339ea6195d7a004d3f37bb958b1bfdda0420e655e2242c4ef3f744',
        'da50aba3686a1d59b548b17bfd9be184cc07d823217db8c3472afa5a24d3fbd8',
      ],
      [
        'public.e4_native_version_complete_guard()',
        '221421d35134ed488dc6485e4b3dec6f8e59fe71f5e014e96556d1413517a25a',
        '9a8dfffe1b7656fceccacc161b78a9b7106f414b68b2662f71504449cb85247a',
      ],
      [
        'public.e4_assert_ledger_complete(text,text)',
        '1fcc9cedf78b3fd97f55c2a1d5e57a3718fc294d0b9c107679f16ba0cd1a4a17',
        'e0a2c047030c8adcbbc837143d7e48f085747917302648c8fc107f4946df45d6',
      ],
      [
        'public.ctsp_lifecycle_guard()',
        '1d93e52023e7f662cd3e57822c6643b3e9792939cccdfe21b27094d75103f93f',
        '3b329daf383862cd8e35d2a0f01590b49ccaad1665b705f43ff6ea6c10362478',
      ],
      [
        'public.ctsp_assert_complete(text,boolean)',
        '1d53ee7296e3ef0e6437e5e9c9ee3042f970454cdb508983bb726e2215fa845a',
        'db4bc4455f294c9a2d94dda3a76191a861b339be536f608a7471f86b2b01d81e',
      ],
    ]) {
      const matches = functions.filter((row) => row.signature === signature);
      if (matches.length !== 1 || matches[0].bodyHash !== previous)
        throw new Error('R5_CI_SETTLEMENT_GUARD_SOURCE_SHAPE');
      matches[0].bodyHash = replacement;
    }
    for (const { signature, previous, replacement, definer } of retired) {
      const matches = functions.filter((row) => row.signature === signature);
      if (
        matches.length !== 1 ||
        matches[0].bodyHash !== previous ||
        matches[0].definer !== definer ||
        JSON.stringify(matches[0].config) !==
          JSON.stringify(definer ? ['search_path=pg_catalog, public, pg_temp'] : null)
      )
        throw new Error('R5_CI_RETIREMENT_CATALOG_SOURCE_SHAPE');
      matches[0].bodyHash = replacement;
    }
    const ordinary = ordinaryTimeRootSource(checkout);
    for (const [signature, previous, replacement] of ordinary.replacements) {
      const matches = functions.filter((row) => row.signature === signature);
      if (matches.length !== 1 || matches[0].bodyHash !== previous)
        throw new Error('R5_CI_ORDINARY_ROOT_GUARD_SOURCE_SHAPE');
      matches[0].bodyHash = replacement;
    }
    const insertion = functions.findIndex(
      (row) => row.signature === 'public.tp_identity_guard_fn()',
    );
    const ordinaryInsertion = functions.findIndex(
      (row) => row.signature === 'public.astr_parent_anchor_guard()',
    );
    if (
      insertion < 0 ||
      ordinaryInsertion < 0 ||
      functions.some((row) => additions.some((addition) => addition.signature === row.signature)) ||
      functions.some((row) => row.signature === ordinary.addition.signature)
    )
      throw new Error('R5_CI_MILESTONE_CATALOG_SOURCE_SHAPE');
    // Preserve every frozen field and its PostgreSQL order. The release, profile
    // and team_join_* signatures sort immediately before the existing tp_* group.
    // astr_ordinary_root_allowed sorts immediately before astr_parent_anchor_guard.
    const withOrdinary = [
      ...functions.slice(0, ordinaryInsertion),
      ordinary.addition,
      ...functions.slice(ordinaryInsertion),
    ];
    if (withdrawal) {
      const at = withOrdinary.findIndex(
        (row) => row.signature === 'public.atc_batch_fence_guard()',
      );
      if (
        at < 1 ||
        withOrdinary[at - 1].signature !== 'public.astr_source_set_hash(text,text)' ||
        withOrdinary.some((row) => row.signature === withdrawal.signature)
      )
        throw new Error('R5_CI_WITHDRAWAL_CATALOG_SOURCE_SHAPE');
      withOrdinary.splice(at, 0, withdrawal);
    }
    for (const { previous, next, guard } of steps) {
      const at = withOrdinary.findIndex((row) => row.signature === next);
      if (
        at < 1 ||
        withOrdinary[at - 1].signature !== previous ||
        withOrdinary.some((row) => row.signature === guard.signature)
      )
        throw new Error('R5_CI_CORRECTION_STEP_CATALOG_SOURCE_SHAPE');
      withOrdinary.splice(at, 0, guard);
    }
    if (review) {
      const at = withOrdinary.findIndex(
        (row) => row.signature === 'public.r5_sync_approved_input_items()',
      );
      if (
        at < 1 ||
        withOrdinary[at - 1].signature !== 'public.r5_correction_seal_phase(text,text)' ||
        withOrdinary.some((row) => row.signature === review.signature)
      )
        throw new Error('R5_CI_REVIEW_CATALOG_SOURCE_SHAPE');
      withOrdinary.splice(at, 0, review);
    }
    const milestoneAt = withOrdinary.findIndex(
      (row) => row.signature === 'public.tp_identity_guard_fn()',
    );
    catalog.functions = [
      ...withOrdinary.slice(0, milestoneAt),
      ...additions,
      ...withOrdinary.slice(milestoneAt),
    ];
    const text = JSON.stringify(catalog).replaceAll(
      '{CI_CALLER_ROLE_OID}',
      `{${identity.roles[R5_CI_ROLES.caller]}}`,
    );
    return JSON.parse(text) as Catalog;
  };
  const base = link(source.catalogs.base, true),
    supplemental = link(source.catalogs.supplemental);
  const migration = readFileSync(
    resolve(
      checkout,
      'prisma/migrations/20261031223000_r5_correction_set_materialization/migration.sql',
    ),
    'utf8',
  );
  const matches = migration.match(
    /CREATE OR REPLACE FUNCTION public\.r5_correction_boundary_preflight\(\) RETURNS void\n[\s\S]*?\nEND;\$\$;/g,
  );
  if (matches?.length !== 1) throw new Error('R5_CI_PREFLIGHT_SOURCE_SHAPE');
  let ddl = matches[0];
  const unboundBody = ddl.match(/ AS \$\$([\s\S]*)\$\$;$/)?.[1];
  if (!unboundBody) throw new Error('R5_UNBOUND_BODY_SHAPE');
  const databasePin = "current_database()<>'" + R5_CI_DATABASE + "'";
  if (ddl.split(databasePin).length !== 2) throw new Error('R5_DATABASE_PIN_SOURCE_CHANGED');
  // Identity has passed the strict identifier check. Never interpolate raw input.
  if (ordinaryLogin)
    ddl = ddl.replace(
      databasePin,
      "current_database() IS DISTINCT FROM (expected_catalog->>'database')",
    );
  const literal = 'expected_catalog CONSTANT jsonb := NULL; -- R5_COMPILED_CATALOG_LITERAL';
  if (ddl.split(literal).length !== 2) throw new Error('R5_CI_NULL_SOURCE_PIN_REQUIRED');
  ddl = ddl.replace(
    literal,
    () =>
      `expected_catalog CONSTANT jsonb := '${JSON.stringify(base).replaceAll("'", "''")}'::jsonb; -- R5_COMPILED_CATALOG_LITERAL`,
  );
  const start = ddl.indexOf('  WITH relations AS (');
  const end = ddl.indexOf(' INTO observed_catalog;', start);
  if (start < 0 || end < start) throw new Error('R5_CI_COLLECTOR_SOURCE_SHAPE');
  const collector = HUMAN_CORRECTION_BASE_CATALOG_SQL.trim();
  if (!collector.endsWith(';')) throw new Error('R5_CI_COLLECTOR_TERMINATOR');
  ddl =
    ddl.slice(0, start) +
    collector.slice(0, -1) +
    ' INTO observed_catalog;' +
    ddl.slice(end + ' INTO observed_catalog;'.length);
  const body = ddl.match(/ AS \$\$([\s\S]*)\$\$;$/)?.[1];
  if (!body) throw new Error('R5_CI_BOUND_BODY_SHAPE');
  const catalogSha256 = sha(canonical({ base, supplemental }));
  return Object.freeze({
    base,
    supplemental,
    ddl,
    unboundBodySha256: sha(unboundBody),
    bodySha256: sha(body),
    catalogSha256,
  });
}

export function r5CiInstalledRecord(
  identity: R5CiInstanceIdentity,
  binding: ReturnType<typeof r5CiSourceBinding>,
  receipts: { readonly installationSha256: string; readonly authenticationSha256: string },
): HumanCorrectionInstalledConnection {
  if (
    ![receipts.installationSha256, receipts.authenticationSha256].every((v) =>
      /^[a-f0-9]{64}$/.test(v),
    )
  )
    throw new Error('R5_CI_SUCCESS_RECEIPTS_REQUIRED');
  return {
    schema: 'srvf-r5-human-correction-installed-connection/v2',
    status: 'INSTALLED_AND_SOURCE_VERIFIED',
    approvalReference: 'disposable-ci-authentication-only',
    sourceQualificationReference: 'checksum-pinned-migrations-and-source-catalog',
    installationReceipt: {
      reference: 'this-disposable-instance/source-comparison',
      sha256: receipts.installationSha256,
    },
    authenticationReceipt: {
      reference: 'this-disposable-instance/real-scram-p-u',
      sha256: receipts.authenticationSha256,
    },
    credentialBindingReference: 'memory-only-this-disposable-instance',
    database: { name: identity.database, oid: identity.databaseOid },
    sessionRole: { name: R5_CI_ROLES.trusted, oid: identity.roles[R5_CI_ROLES.trusted] },
    callerRole: { name: R5_CI_ROLES.caller, oid: identity.roles[R5_CI_ROLES.caller] },
    ownerRole: { name: R5_CI_ROLES.owner, oid: identity.roles[R5_CI_ROLES.owner] },
    writerRole: { name: R5_CI_ROLES.writer, oid: identity.roles[R5_CI_ROLES.writer] },
    untrustedRole: { name: R5_CI_ROLES.untrusted, oid: identity.roles[R5_CI_ROLES.untrusted] },
    source: {
      clusterSystemIdentifier: identity.cluster,
      expectedCatalogSha256: binding.catalogSha256,
      installedPreflightBodySha256: binding.bodySha256,
      baseCatalog: binding.base,
      supplementalCatalog: binding.supplemental,
    },
  };
}
