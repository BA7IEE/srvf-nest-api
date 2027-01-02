import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  r5CiInstalledRecord,
  r5CiSourceBinding,
  R5_CI_DATABASE,
  R5_CI_ROLES,
  r5CiMigrationSources,
} from '../../test/helpers/r5-ci-source-binding';
import { createHash } from 'node:crypto';
import type { PrismaService } from './prisma.service';
import {
  createHumanCorrectionTrustedConnection,
  humanCorrectionCatalogSha256,
  humanCorrectionTargetSha256,
} from '../modules/activities/human-correction-trusted-connection';
import { withHistorical178 } from '../../test/helpers/r5-historical-178';
import * as inventory from '../../test/helpers/migration-inventory';

const identity = {
  database: R5_CI_DATABASE,
  databaseOid: 10,
  cluster: '12345',
  roles: Object.fromEntries(Object.values(R5_CI_ROLES).map((name, i) => [name, i + 20])),
};

// Test-only historical replay. Verify the complete checkout before selecting
// the pinned prefix. Never change the live compiler or accept a caller catalog.
function historicalBinding(count: 179 | 180 | 181) {
  const migrations = inventory.historicalMigrationSources(
    inventory.currentMigrationInventory(),
    count === 179
      ? '20261230031000_activity_participation_intent_and_recruitment'
      : count === 180
        ? '20261231140000_ordinary_settlement_withdrawal'
        : '20270101031800_completed_correction_steps',
  );
  const hash = createHash('sha256').update(JSON.stringify(migrations)).digest('hex');
  const expected =
    count === 179
      ? 'a1a0c1f83eaadbab8fb7b23f477fc23c9f42010cbcad99e835b4bbbb7aa4333e'
      : count === 180
        ? '866fb3ba6a24b2396e01c93f63ec4894d1871da1a5b0b3f6087e84767cbcfd1b'
        : 'a357b6b11eab3992687d2d65aec23e02bfda6b1ded06303d0baeb76b6e1fcf7b';
  if (migrations.length !== count || hash !== expected)
    throw new Error(`Unexpected historical ${count} inventory`);
  const historical = jest.spyOn(inventory, 'currentMigrationInventory').mockReturnValue({
    names: migrations.map((migration) => migration.name),
    count: migrations.length,
    migrations,
  });
  try {
    return r5CiSourceBinding(identity);
  } finally {
    historical.mockRestore();
  }
}

describe('disposable CI source binding, no database or authentication', () => {
  it('links only independently captured identities and preserves every expected field', () => {
    const built = r5CiSourceBinding(identity);
    expect(built.base.tables).toHaveLength(26);
    expect(built.supplemental.tables).toHaveLength(5);
    expect(built.supplemental.tables.map((t) => t.name)).toEqual([
      'ActivityBatchJob',
      'ActivityBatchJobItem',
      'ActivityInvitation',
      'ActivitySession',
      'HumanCorrectionJobItem',
    ]);
    expect(historicalBinding(179).base.functions).toHaveLength(207);
    expect(historicalBinding(180).base.functions).toHaveLength(208);
    expect(historicalBinding(181).base.functions).toHaveLength(210);
    expect(built.base.functions).toHaveLength(211);
    expect(
      built.base.functions.filter(
        (f) => f.signature === 'public.release_voided_v2_reversal_claims()',
      ),
    ).toEqual([
      expect.objectContaining({
        bodyHash: 'd989d0bc019033d6d20211bc416e13639735a31256b07777e205b7b02f4ea565',
        definer: true,
        acl: '{postgres=X/postgres}',
        config: ['search_path=pg_catalog, pg_temp'],
        returnType: 'trigger',
      }),
    ]);
    expect(built.base.databaseOid).toBe(10);
    expect(JSON.stringify(built.base)).not.toContain('CI_CALLER_ROLE_OID');
    expect(built.base.functions).toEqual(built.supplemental.functions);
    expect(built.catalogSha256).toBe(humanCorrectionCatalogSha256(built.base, built.supplemental));
    expect(built.ddl).toContain('LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog');
    expect(built.ddl).toContain('materializer role has unapproved capabilities or ownership');
    expect(built.ddl).toContain(
      'materialization dependency catalog differs from fixed source pins',
    );
  });

  it('pins the profile trigger signature, position, attributes and exact source bytes in both catalogs', () => {
    const { base, supplemental } = r5CiSourceBinding(identity);
    const signature = 'public.srvf_advance_member_profile_revision()';
    for (const { functions } of [base, supplemental]) {
      expect(functions.filter((row) => row.signature === signature)).toStrictEqual([
        {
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
          bodyHash: '2403dd69e84b5b55fe0d8ac77939e35de9281377a01367fa9e6123dac0ff9b97',
          sqlBody: null,
        },
      ]);
      const index = functions.findIndex((row) => row.signature === signature);
      expect(functions[index - 1].signature).toBe('public.release_voided_v2_reversal_claims()');
      expect(functions[index + 1].signature).toBe('public.team_join_milestone_immutable()');
    }
  });

  it('includes only the reviewed map columns with their exact PostgreSQL defaults', () => {
    const { base, supplemental } = withHistorical178(() => r5CiSourceBinding(identity));
    const note = {
      name: 'locationSupplement',
      type: 'text',
      typmod: -1,
      notNull: false,
      default: null,
      collation: '"default"',
      generated: '',
      identity: '',
      acl: null,
    };
    const activity = base.tables.find((t) => t.name === 'Activity');
    const session = supplemental.tables.find((t) => t.name === 'ActivitySession');
    const columns = (table: { name: string } | undefined) => {
      if (!table || !('columns' in table) || !Array.isArray(table.columns))
        throw new Error('Missing catalog columns');
      return table.columns as unknown[];
    };
    expect(columns(activity)).toHaveLength(75);
    expect(columns(activity).slice(-2)).toEqual([
      {
        name: 'isOnline',
        number: 76,
        type: 'boolean',
        typmod: -1,
        notNull: true,
        default: 'false',
        collation: '-',
        generated: '',
        identity: '',
        acl: null,
      },
      { ...note, number: 77 },
    ]);
    expect(columns(session)).toHaveLength(32);
    expect(columns(session).at(-1)).toEqual({ ...note, number: 32 });
  });

  describe('179 仅向原 Activity 目录追加本人确认列和对应约束', () => {
    const previous = withHistorical178(() => r5CiSourceBinding(identity));
    const current = historicalBinding(179);
    const check = 'activity_owner_participation_intent_check';
    const buildRecord = (binding: typeof current) =>
      r5CiInstalledRecord(identity, binding, {
        installationSha256: 'a'.repeat(64),
        authenticationSha256: 'b'.repeat(64),
      });
    function activity(base: typeof current.base) {
      const table = base.tables.find((t) => t.name === 'Activity');
      if (!table || !('columns' in table) || !('constraints' in table))
        throw new Error('Missing Activity catalog');
      return table as {
        name: string;
        columns: { name: string; type: string; default: string | null }[];
        constraints: { name: string; definition: string }[];
      };
    }

    it('其余字段和目录不变，核准的列号、可空性、默认值与约束正文必须一致', () => {
      const base = JSON.parse(JSON.stringify(current.base)) as typeof current.base;
      const { columns, constraints } = activity(base);
      expect(columns).toHaveLength(76);
      expect(columns.pop()).toStrictEqual({
        name: 'ownerParticipationIntent',
        number: 78,
        type: 'jsonb',
        typmod: -1,
        notNull: false,
        default: null,
        collation: '-',
        generated: '',
        identity: '',
        acl: null,
      });
      const index = constraints.findIndex((entry) => entry.name === check);
      expect(constraints[index - 1].name).toBe('activity_metric_selection_shape_check');
      expect(constraints[index + 1].name).toBe('activity_registration_mode_code_check');
      const [{ definition, ...added }] = constraints.splice(index, 1);
      expect(added).toStrictEqual({
        name: check,
        type: 'c',
        validated: true,
        deferrable: false,
        initiallyDeferred: false,
      });
      expect(typeof definition).toBe('string');
      expect(createHash('sha256').update(definition).digest('hex')).toBe(
        '810b07882bb2fa915ce4f959df90e409403a3ba5f105b2135667021c59bbe642',
      );
      expect(base).toStrictEqual(previous.base);
      expect(current.supplemental).toStrictEqual(previous.supplemental);
      expect(current.bodySha256).not.toBe(previous.bodySha256);
      expect(current.catalogSha256).not.toBe(previous.catalogSha256);
    });

    it('178 与 179 的目录、批准目标不可替换或混用', () => {
      const client = {} as PrismaService;
      for (const [a, b] of [
        [previous, current],
        [current, previous],
      ]) {
        const record = buildRecord(a);
        const target = humanCorrectionTargetSha256(record);
        expect(createHumanCorrectionTrustedConnection(client, record, target)).toBeTruthy();
        expect(() =>
          createHumanCorrectionTrustedConnection(client, buildRecord(b), target),
        ).toThrow();
        const mixed = { ...record, source: { ...record.source, baseCatalog: b.base } };
        expect(() => createHumanCorrectionTrustedConnection(client, mixed, target)).toThrow();
      }
    });

    it.each(['缺列', '错类型', '改默认', '缺约束', '弱化约束'])('拒绝 179 目录变动 %s', (what) => {
      const record = structuredClone(buildRecord(current));
      const target = humanCorrectionTargetSha256(record);
      const { columns, constraints } = activity(record.source.baseCatalog);
      const last = columns[columns.length - 1];
      const index = constraints.findIndex((entry) => entry.name === check);
      expect(last.name).toBe('ownerParticipationIntent');
      expect(index).toBeGreaterThan(0);
      if (what === '缺列') columns.pop();
      if (what === '错类型') last.type = 'text';
      if (what === '改默认') last.default = "'{}'::jsonb";
      if (what === '缺约束') constraints.splice(index, 1);
      if (what === '弱化约束') constraints[index].definition = 'CHECK (true)';
      expect(() =>
        createHumanCorrectionTrustedConnection({} as PrismaService, record, target),
      ).toThrow();
    });
  });

  describe('180 只在两份函数目录增加撤回回执保护', () => {
    const previous = historicalBinding(179);
    const current = historicalBinding(180);
    const signature = 'public.aswr_immutable()';
    const receipt = (binding: typeof current) =>
      r5CiInstalledRecord(identity, binding, {
        installationSha256: 'a'.repeat(64),
        authenticationSha256: 'b'.repeat(64),
      });

    it.each(['base', 'supplemental'] as const)('逐字段、逐序比对 %s', (section) => {
      const catalog = current[section];
      const functions = [...catalog.functions];
      expect(functions).toHaveLength(208);
      const at = functions.findIndex((row) => row.signature === signature);
      expect(at).toBeGreaterThan(0);
      expect(functions[at - 1].signature).toBe('public.astr_source_set_hash(text,text)');
      expect(functions[at + 1].signature).toBe('public.atc_batch_fence_guard()');
      expect(functions.splice(at, 1)).toStrictEqual([
        {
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
          bodyHash: 'b8bb83dcdc0b436f0ca25b2b5f601f4cfd7b1dee6fa8ac4beafb666e18a842e9',
          sqlBody: null,
        },
      ]);
      expect({ ...catalog, functions }).toStrictEqual(previous[section]);
    });

    it('拒绝 179 与 180 的回执、目录和批准目标互换', () => {
      const client = {} as PrismaService;
      expect(current.bodySha256).not.toBe(previous.bodySha256);
      expect(current.catalogSha256).not.toBe(previous.catalogSha256);
      for (const [a, b] of [
        [previous, current],
        [current, previous],
      ]) {
        const record = receipt(a);
        const target = humanCorrectionTargetSha256(record);
        expect(createHumanCorrectionTrustedConnection(client, record, target)).toBeTruthy();
        expect(() => createHumanCorrectionTrustedConnection(client, receipt(b), target)).toThrow();
        for (const key of ['baseCatalog', 'supplementalCatalog'] as const) {
          const mixed = { ...record, source: { ...record.source, [key]: receipt(b).source[key] } };
          expect(() => createHumanCorrectionTrustedConnection(client, mixed, target)).toThrow();
        }
      }
    });
  });

  describe('181 隔离认证只在两份函数目录加入更正步骤保护', () => {
    const previous = historicalBinding(180);
    const current = historicalBinding(181);
    const guards = [
      {
        signature: 'public.check_correction_step_anchor()',
        bodyHash: 'cf4937e9ceac4ae0ce9409505509f29dd02029ef9dbd488cfc9d3c6798415817',
        before: 'public.attendance_punch_event_append_only_guard()',
        after: 'public.cleanup_correction_pending_segment(text,text)',
      },
      {
        signature: 'public.deny_correction_step_mutation()',
        bodyHash: 'fbcd00843102cb2cbabd360b348a69678fdcb4621ec55e1d62e73389dec92b05',
        before: 'public.d7_2_reject_mutation()',
        after: 'public.e4_assert_complete(text,boolean)',
      },
    ];

    it.each(['base', 'supplemental'] as const)('两项精确增量之外，%s 保留 180 全部字段', (key) => {
      const functions = [...current[key].functions];
      expect(functions).toHaveLength(210);
      for (const { signature, bodyHash, before, after } of guards) {
        const index = functions.findIndex((row) => row.signature === signature);
        expect(index).toBeGreaterThan(0);
        expect(functions[index - 1].signature).toBe(before);
        expect(functions[index + 1].signature).toBe(after);
        expect(functions.splice(index, 1)).toStrictEqual([
          {
            signature,
            bodyHash,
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
            sqlBody: null,
          },
        ]);
      }
      expect({ ...current[key], functions }).toStrictEqual(previous[key]);
    });

    it('拒绝 180 与 181 互用目录和批准目标，未绑定保护不变', () => {
      const client = {} as PrismaService;
      const receipt = (binding: typeof current) =>
        r5CiInstalledRecord(identity, binding, {
          installationSha256: 'a'.repeat(64),
          authenticationSha256: 'b'.repeat(64),
        });
      expect(current.unboundBodySha256).toBe(previous.unboundBodySha256);
      expect(current.bodySha256).not.toBe(previous.bodySha256);
      expect(current.catalogSha256).not.toBe(previous.catalogSha256);
      for (const [a, b] of [
        [previous, current],
        [current, previous],
      ]) {
        const record = receipt(a);
        const target = humanCorrectionTargetSha256(record);
        expect(createHumanCorrectionTrustedConnection(client, record, target)).toBeTruthy();
        expect(() => createHumanCorrectionTrustedConnection(client, receipt(b), target)).toThrow();
        for (const key of ['baseCatalog', 'supplementalCatalog'] as const) {
          const mixed = { ...record, source: { ...record.source, [key]: receipt(b).source[key] } };
          expect(() => createHumanCorrectionTrustedConnection(client, mixed, target)).toThrow();
        }
      }
    });
  });

  describe('182 只向可信登录开放固定更正操作，保留 181 的目录和安装记录', () => {
    const previous = historicalBinding(181);
    const current = r5CiSourceBinding(identity);
    const executor = 'r5_review_executor_20270101';
    const signature = 'public.r5_review_completed(text,text,text,text,jsonb)';

    it.each(['base', 'supplemental'] as const)('核对 %s 的函数、权限和全部未变字段', (key) => {
      const functions = [...current[key].functions];
      expect(functions).toHaveLength(211);
      const at = functions.findIndex((fn) => fn.signature === signature);
      expect(functions[at - 1].signature).toBe('public.r5_correction_seal_phase(text,text)');
      expect(functions[at + 1].signature).toBe('public.r5_sync_approved_input_items()');
      expect(functions.splice(at, 1)).toStrictEqual([
        {
          signature,
          owner: executor,
          language: 'plpgsql',
          kind: 'f',
          definer: true,
          config: ['search_path=pg_catalog, public, pg_temp'],
          acl: `{${executor}=X/${executor},${R5_CI_ROLES.trusted}=X/${executor}}`,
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
          bodyHash: '172a6164089e9a1625c3621d73003597b84a0a87305c803a2e183336dadc3e65',
          sqlBody: null,
        },
      ]);
      // A host structuredClone changes the prototypes of Jest's catalog objects.
      // Rebuild the independently pinned 181 input in this realm before editing ACLs.
      const expected = historicalBinding(181)[key];
      expect(expected).toStrictEqual(previous[key]);
      if (key === 'base') {
        for (const [name, fields] of [
          ['User', 'id memberId status deletedAt'],
          [
            'AttendanceCorrectionRequest',
            'id version baseClosureRevision statusCode requestHash submittedByUserId reviewedByUserId reviewedAt reviewNote',
          ],
        ]) {
          const table = expected.tables.find((row) => row.name === name) as {
            name: string;
            columns: { name: string; acl: string | null }[];
          };
          for (const field of fields.split(' ')) {
            const column = table.columns.find((row) => row.name === field)!;
            const materializer = name === 'AttendanceCorrectionRequest' && field === 'id';
            expect(column.acl).toBe(materializer ? '{r5_mat_writer_20261029_q1=w/postgres}' : null);
            const prefix = materializer ? 'r5_mat_writer_20261029_q1=w/postgres,' : '';
            column.acl = `{${prefix}${executor}=${field === 'id' ? 'rw' : 'r'}/postgres}`;
          }
        }
      }
      expect({ ...current[key], functions }).toStrictEqual(expected);
    });

    it('拒绝 181 的批准目标、目录混用和旧执行身份', () => {
      const client = {} as PrismaService;
      const receipt = (binding: typeof current) =>
        r5CiInstalledRecord(identity, binding, {
          installationSha256: 'a'.repeat(64),
          authenticationSha256: 'b'.repeat(64),
        });
      const old = receipt(previous);
      const next = receipt(current);
      const target = humanCorrectionTargetSha256(next);
      expect(current.unboundBodySha256).toBe(previous.unboundBodySha256);
      expect(current.bodySha256).not.toBe(previous.bodySha256);
      expect(createHumanCorrectionTrustedConnection(client, next, target)).toBeTruthy();
      expect(() => createHumanCorrectionTrustedConnection(client, old, target)).toThrow();
      expect(() =>
        createHumanCorrectionTrustedConnection(client, next, humanCorrectionTargetSha256(old)),
      ).toThrow();
      for (const key of ['baseCatalog', 'supplementalCatalog'] as const) {
        const source = { ...next.source, [key]: old.source[key] };
        const mixed = {
          ...next,
          source: {
            ...source,
            expectedCatalogSha256: humanCorrectionCatalogSha256(
              source.baseCatalog,
              source.supplementalCatalog,
            ),
          },
        };
        expect(() =>
          createHumanCorrectionTrustedConnection(client, mixed, humanCorrectionTargetSha256(mixed)),
        ).toThrow();
      }
    });
  });

  it('requires the exact department visibility check from the pinned Activity migration', () => {
    const { base } = r5CiSourceBinding(identity);
    const activity = base.tables.find((table) => table.name === 'Activity');
    if (!activity || !('constraints' in activity) || !Array.isArray(activity.constraints))
      throw new Error('Missing Activity constraints');
    expect(activity.constraints).toContainEqual({
      name: 'activity_visibility_code_check',
      type: 'c',
      validated: true,
      deferrable: false,
      initiallyDeferred: false,
      definition: `CHECK ((("visibilityCode" IS NULL) OR ("visibilityCode" = ANY (ARRAY['internal'::text, 'department'::text, 'invitation'::text]))))`,
    });
  });

  it('round trips the entire SQL literal including dollar-single-quote regex endings', () => {
    const built = r5CiSourceBinding(identity);
    const start = built.ddl.indexOf("expected_catalog CONSTANT jsonb := '");
    const end = built.ddl.indexOf("'::jsonb; -- R5_COMPILED_CATALOG_LITERAL", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const literal = built.ddl.slice(start + "expected_catalog CONSTANT jsonb := '".length, end);
    expect(JSON.parse(literal.replaceAll("''", "'"))).toEqual(built.base);
    expect(built.ddl.split('expected_catalog CONSTANT jsonb :=')).toHaveLength(2);
  });

  it('rejects foreign targets, invalid or reattached identity and missing success receipts', () => {
    expect(() => r5CiSourceBinding({ ...identity, database: 'app_test' })).toThrow();
    expect(() => r5CiSourceBinding({ ...identity, databaseOid: 0 })).toThrow();
    expect(() =>
      r5CiSourceBinding({
        ...identity,
        roles: { ...identity.roles, [R5_CI_ROLES.trusted]: identity.roles[R5_CI_ROLES.untrusted] },
      }),
    ).toThrow();
    const built = r5CiSourceBinding(identity);
    expect(() =>
      r5CiInstalledRecord(identity, built, {
        installationSha256: '',
        authenticationSha256: 'a'.repeat(64),
      }),
    ).toThrow();
  });

  it.each([
    0,
    155,
    156,
    157,
    160,
    178,
    179,
    180,
    181,
    r5CiMigrationSources().findIndex((m) => m.name === '20261225010000_member_profile_revision'),
  ])('rejects migration source drift at index %s before building a binding', (index) => {
    const scratch = mkdtempSync(join(tmpdir(), 'r5-ci-source-'));
    try {
      for (const migration of r5CiMigrationSources()) {
        const dir = join(scratch, 'prisma/migrations', migration.name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, 'migration.sql'),
          readFileSync(join(process.cwd(), 'prisma/migrations', migration.name, 'migration.sql')),
        );
      }
      const first = r5CiMigrationSources()[index].name;
      writeFileSync(
        join(scratch, 'prisma/migrations', first, 'migration.sql'),
        '-- replaced source',
      );
      expect(() => r5CiSourceBinding(identity, scratch)).toThrow('R5_CI_MIGRATION_SOURCE_CHANGED');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('retains the frozen catalog except the reviewed successor additions and function bodies', () => {
    const frozen = JSON.parse(
      readFileSync(join(process.cwd(), 'test/fixtures/r5-ci-source-catalog.json'), 'utf8'),
    ) as { catalogs: { base: { functions: Record<string, unknown>[] } } };
    const built = historicalBinding(179);
    const added = new Set([
      'public.release_voided_v2_reversal_claims()',
      'public.srvf_advance_member_profile_revision()',
      'public.team_join_milestone_immutable()',
      'public.team_join_milestone_insert_guard()',
      'public.team_join_notice_protocol_immutable()',
      'public.astr_ordinary_root_allowed(text,text,text)',
    ]);
    const reviewedBodies: Record<string, string> = {
      'public.e4_assert_complete(text,boolean)':
        'da50aba3686a1d59b548b17bfd9be184cc07d823217db8c3472afa5a24d3fbd8',
      'public.e4_native_version_complete_guard()':
        '9a8dfffe1b7656fceccacc161b78a9b7106f414b68b2662f71504449cb85247a',
      'public.e4_assert_ledger_complete(text,text)':
        'e0a2c047030c8adcbbc837143d7e48f085747917302648c8fc107f4946df45d6',
      'public.ctsp_lifecycle_guard()':
        '3b329daf383862cd8e35d2a0f01590b49ccaad1665b705f43ff6ea6c10362478',
      'public.ctsp_assert_complete(text,boolean)':
        'db4bc4455f294c9a2d94dda3a76191a861b339be536f608a7471f86b2b01d81e',
      'public.ptl_entry_insert_guard()':
        '4da0dc0e822f40cbcb0706f542506c5cdc5dbc888246977e0360af8637878665',
      'public.ptl_manifest_insert_guard()':
        '02993ecad6bf292c995b999f3123ad8dfcf748cba884e1a443519d4b82e9d7e4',
      'public.astr_receipt_complete_guard()':
        'fcc2cf586bfd63ea0d4ae28cf09d79be64377c06881afa30e0fcc0545c7a9899',
      'public.astr_parent_anchor_guard()':
        'e83ae793d1c0394705acc7bc5ea7220970bad1834eefdadedd15620a3da774bd',
      'public.csar_insert_guard_fn()':
        '80e63087f1ce7dddd5d6b158d1617dd6305b36d3cc461633f1e5e3e0cacd1dab',
      'public.cscr_insert_guard_fn()':
        '2bf36e84a01c7d5c8d6ecae2165c0f8ba252937d41dd5cff23b69efebab24b84',
      'public.cslsa_insert_guard_fn()':
        'cd6eca0e762fce6da1ced214d885172ac8367956dfc56a72a80ba9169372549a',
    };
    expect(built.base.functions.filter((row) => !added.has(String(row.signature)))).toEqual(
      frozen.catalogs.base.functions.map((row) => {
        const bodyHash = reviewedBodies[String(row.signature)];
        return bodyHash ? { ...row, bodyHash } : row;
      }),
    );
    expect(r5CiMigrationSources()).toEqual(inventory.currentMigrationInventory().migrations);
    expect(built.base.functions.filter((row) => added.has(String(row.signature)))).toHaveLength(6);
  });
});
