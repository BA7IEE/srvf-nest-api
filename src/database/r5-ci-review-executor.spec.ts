import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

// Exercise the driver's actual checks and cleanup in memory. No CLI, login,
// Docker, SQL execution, environment file or real cluster is involved.
const probe = String.raw`
import ast
import copy
import hashlib
import json
import re
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

repo = Path(sys.argv[1])
source = (repo/'test/helpers/r5-ci-authentication.py').read_text()
tree = ast.parse(source)
roles = ['r5_boundary_owner_h7c6', 'r5_boundary_caller_h7c6', 'r5_mat_writer_20261029_q1',
         'r5_human_queue_login_20261030_q1', 'r5_untrusted_caller_login_20261030_q1']
executor = 'r5_review_executor_20270101'
migration_root = repo/'prisma/migrations'
optional_migration = '20990101120000_unreviewed'
optional_sql = 'SELECT 42;\n'
migration_names = sorted(p.name for p in migration_root.iterdir() if p.is_dir())
assert len(migration_names) == 183
assert migration_names[-3:] == ['20270101031800_completed_correction_steps',
                                '20270101031900_trusted_correction_review',
                                '20270101133500_activity_initiation_mode']
migration_sql = {name: (migration_root/name/'migration.sql').read_bytes().decode('utf8') for name in migration_names}
sources_183 = [{'name': name, 'sha256': hashlib.sha256(migration_sql[name].encode('utf8')).hexdigest()} for name in migration_names]
assert hashlib.sha256(json.dumps(sources_183, sort_keys=True, separators=(',',':')).encode()).hexdigest() == '00d7a09ba6eac83280cddd392ea988440bced42e956d33baa6989858a89d7604'
parts_183 = ['\\echo ' + name + '\n' + migration_sql[name] for name in migration_names]
part_184 = '\\echo ' + optional_migration + '\n' + optional_sql
parts_184 = parts_183 + [part_184]
install_183 = '\n'.join(parts_183)
install_184 = install_183 + '\n' + part_184
sources_184 = sources_183 + [{'name': optional_migration, 'sha256': hashlib.sha256(optional_sql.encode('utf8')).hexdigest()}]
install = install_183
definitions = [n for n in tree.body if
    (isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name)
     and n.targets[0].id in ('DB', 'ROLES', 'REVIEW_EXECUTOR', 'REVIEW_MIGRATION',
         'REVIEW_MIGRATION_SHA256', 'REVIEW_INSTALL_SOURCE_DIGESTS')) or
    (isinstance(n, ast.FunctionDef) and n.name in
     ('clean', 'fixture_identity', 'provision_review_executor', 'verify_review_install'))]
driver, = [n for n in tree.body if isinstance(n, ast.Try)]
def part(nodes):
    return compile(ast.Module(body=nodes, type_ignores=[]), '<fixture>', 'exec')
def position(prefix):
    return next(i for i, n in enumerate(driver.body) if ast.get_source_segment(source, n).startswith(prefix))
setup = part(driver.body[position('identity = fixture_identity'):position('negative = sql')])
inner_try = next(i for i, n in enumerate(driver.finalbody) if isinstance(n, ast.Try))
close = part(driver.finalbody[:inner_try+1])
finish = part(driver.finalbody[inner_try+1:])
exit_code = part([next(n for n in tree.body[tree.body.index(driver)+1:] if isinstance(n, ast.Raise))])
main_failure = part(driver.handlers[0].body)
oid = 20500
five = dict(zip(roles, range(20100, 20105)))
base = dict(database='app_test_r5_setmat_20261029_q1', databaseOid=20000, cluster='12345', roles=five)
edges = [[20101, 20103, False, True, True, 10], [20101, 20104, False, True, False, 10]]

# Independent expectations: expand exactly the explicit column lists from pinned SQL.
columns = []
for grants, table in re.findall(r'GRANT (SELECT [^;]+?) ON public\.("?[\w]+"?) TO '+executor+r';',
                                ' '.join(install.split())):
    for kind, fields in re.findall(r'(SELECT|UPDATE|INSERT) \(([^)]+)\)', grants):
        columns.extend([table.strip('"'), col.strip(' "'), kind, True] for col in fields.split(','))
review_sql = migration_sql['20270101031900_trusted_correction_review']
assert not re.search(r'SECURITY\s+DEFINER', review_sql, re.I)
assert len(columns) == 52 and not any(table == 'AttendanceCorrectionRequest' for table, *_ in columns)
assert len(re.findall(r'^\s*GRANT ', review_sql, re.M)) == 8
assert re.findall(r'^\s*GRANT (.*) TO '+roles[3]+r';', review_sql, re.M) == [
    'SELECT ON public.r5_review_lookup', 'INSERT ON public.r5_review_append',
    'EXECUTE ON FUNCTION public.r5_review_completed(text,text,text,text,jsonb)']
assert 'WITH LOCAL CHECK OPTION' in review_sql
assert 'FOR UPDATE OF q' in review_sql
access = dict(confined=True, clients=True, columns=columns,
              views=[['r5_review_append', 20103, oid, 'INSERT', False],
                     ['r5_review_lookup', 20103, oid, 'SELECT', False]],
              execute=[[20103, 10, 'EXECUTE', False]])

class Fixture(unittest.TestCase):
    def setUp(self):
        self.reset_fixture()

    def reset_fixture(self):
        self.calls, self.saved, self.writes, self.docker_failures = [], {}, [], set()
        self.raw_override = {}
        original = dict(base, sealed=True, edges=edges)
        six = dict(original, roles={**five, executor: oid})
        self.rows = {'identity': original, 'executor-identity': six,
            'executor-empty': True, 'installed-identity': six, 'installed-executor-access': access,
            'independent-closeout': dict(rolesSealed=True, otherClients=0, prepared=0),
            'closeout-identity': six, 'closeout-executor-access': access}
        self.rows = {name: copy.deepcopy(data) for name, data in self.rows.items()}
        self.sql = {}
        def psql_text(label, statement):
            value = self.rows[label]
            if label == 'executor-empty':
                # PostgreSQL psql -qAt prints a raw SQL boolean as t/f, but a
                # JSON-serialized boolean as true/false (and an object as JSON).
                if re.search(r'\bto_jsonb\s*\(', statement, re.I):
                    return json.dumps(value)
                if "jsonb_build_object('empty'" in statement:
                    return json.dumps({'empty': value})
                return 't' if value is True else 'f'
            return json.dumps(value)
        def query(sql, label, **kw):
            self.calls.append(label)
            self.sql[label] = sql
            raw = self.raw_override.get(label)
            if raw is None:
                raw = psql_text(label, sql)
            return json.loads(raw)
        def write(sql, label, **kw):
            self.calls.append(label)
            self.writes.append(sql)
        def save(name, data):
            self.calls.append(name)
            self.saved[name] = copy.deepcopy(data)
        def docker(argv, label, **kw):
            self.calls.append(label)
            if label in self.docker_failures:
                raise RuntimeError('SYNTHETIC_'+label.upper())
            return SimpleNamespace(stdout='0' if label == 'pg-wait' else '')
        self.scope = dict(query=query, sql=write, save=save, docker=docker, hashlib=hashlib, re=re,
            json=json, time=time, started=time.monotonic(), repo=repo,
            env={'GITHUB_ACTIONS':'true'}, args=SimpleNamespace(regressions=True, regression_shard='d7'),
            migration_install_sql=lambda _: install,
            verified_migration_sources=lambda _: copy.deepcopy(sources_183),
            receipt={}, review_binding=None, passwords=[],
            pg_exit_evidence=lambda *_: {}, cid='pg', app_cid='app', socket_volume='tmpfs', label='test')
        exec(part(definitions), self.scope)

    def finish_scope(self):
        exec(close, self.scope)
        exec(finish, self.scope)
        try:
            exec(exit_code, self.scope)
        except SystemExit as error:
            return error.code
        self.fail('driver exited without SystemExit')

    def fail_main(self, reason):
        try:
            raise RuntimeError(reason)
        except RuntimeError as error:
            self.scope['error'] = error
            exec(main_failure, self.scope)

    def test_both_shards_keep_original_identity_and_seal_executor(self):
        self.assertEqual(self.scope['ROLES'], roles)
        self.assertEqual(len(columns), 52)
        for shard in ('d7', 'remaining'):
            with self.subTest(shard=shard):
                self.reset_fixture()
                self.scope['args'].regression_shard = shard
                exec(setup, self.scope)
                self.assertEqual(self.saved['IDENTITY.json'], base)
                self.assertEqual(self.saved['REVIEW-EXECUTOR.json'], dict(name=executor, oid=oid, initiallyEmpty=True))
                self.assertEqual(self.calls, ['identity', 'IDENTITY.json', 'sealed-review-executor',
                    'executor-identity', 'executor-empty', 'REVIEW-EXECUTOR.json', 'install-migrations',
                    'installed-identity', 'installed-executor-access'])
                self.assertEqual(self.writes, ['CREATE ROLE '+executor+' NOLOGIN NOINHERIT NOSUPERUSER '
                    'NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL;', install])
                exec(close, self.scope)
                self.assertTrue(self.scope['cleanup']['sealed']['reviewVerified'])
                self.assertEqual(self.scope['cleanup']['status'], 'PASS')
                self.assertEqual(self.calls[-5:], ['pg-wait', 'pg-remove', 'no-containers',
                                                   'socket-tmpfs-remove', 'no-socket-volumes'])
                self.assertNotIn(executor, self.writes[-1])

    def test_reject_other_routes_and_unpinned_install_before_create(self):
        for key, value in [('regression_shard', None), ('regressions', False),
                           ('regression_shard', 'other'), ('env', {}), ('source', install+' ')]:
            self.reset_fixture()
            if key == 'env': self.scope[key] = value
            elif key == 'source': self.scope['migration_install_sql'] = lambda _: value
            else: setattr(self.scope['args'], key, value)
            with self.assertRaisesRegex(RuntimeError, 'REVIEW_(INSTALL_SOURCE|FIXTURE_SCOPE)_REJECTED'):
                exec(setup, self.scope)
            self.assertEqual(self.writes, [])

    def test_reject_missing_or_extra_roles_reused_oids_and_cross_instance_changes(self):
        for phase in ('identity', 'executor-identity', 'installed-identity'):
            for change in ('extra', 'missing', 'alias', 'range', 'flags', 'membership', 'grantor'):
                self.reset_fixture()
                row = self.rows[phase]
                target = roles[0] if phase == 'identity' else executor
                if change == 'extra': row['roles']['unrelated'] = oid+1
                if change == 'missing': del row['roles'][target]
                if change == 'alias': row['roles'][target] = five[roles[1]]
                if change == 'range': row['roles'][target] = 4294967296
                if change == 'flags': row['sealed'] = False
                if change == 'membership': row['edges'].append([oid, 20104, False, True, False, 10])
                if change == 'grantor': row['edges'][0][-1] = oid
                with self.assertRaisesRegex(RuntimeError, 'FIXTURE_(IDENTITY|MEMBERSHIP)_REJECTED'):
                    exec(setup, self.scope)
                if phase == 'identity': self.assertEqual(self.writes, [])
                if phase != 'installed-identity': self.assertNotIn('install-migrations', self.calls)
        for field in ('cluster', 'databaseOid', 'original', 'executor'):
            self.reset_fixture()
            row = self.rows['installed-identity']
            if field == 'cluster': row[field] = '12346'
            elif field == 'databaseOid': row[field] += 1
            else: row['roles'][executor if field == 'executor' else roles[0]] += 1000
            with self.assertRaisesRegex(RuntimeError, 'FIXTURE_IDENTITY_CHANGED'):
                exec(setup, self.scope)

    def test_only_sealed_role_with_no_prior_dependencies_can_reach_install(self):
        self.rows['executor-empty'] = False
        with self.assertRaisesRegex(RuntimeError, 'REVIEW_EXECUTOR_NOT_EMPTY'):
            exec(setup, self.scope)
        self.assertNotIn('install-migrations', self.calls)
        query = self.sql['executor-identity']
        for token in ('rolcanlogin', 'rolinherit', 'rolsuper', 'rolcreatedb', 'rolcreaterole',
                      'rolreplication', 'rolbypassrls', 'rolpassword IS NULL', 'pg_auth_members',
                      'pg_db_role_setting', 'server_version_num', 'oid >= 16384'):
            self.assertIn(token, query)
        self.assertNotIn("LIKE 'r5", query)
        self.assertIn('pg_shdepend', self.sql['executor-empty'])

    def test_reject_extra_owner_effective_rights_missing_grants_and_delegation(self):
        for error in ('owner', 'clients', 'missing', 'extra', 'view-alter', 'view-delete', 'view-public', 'executor', 'delegate', 'public', 'caller', 'untrusted'):
            self.reset_fixture()
            row = self.rows['installed-executor-access']
            if error == 'owner': row['confined'] = False
            if error == 'clients': row['clients'] = False
            if error == 'missing': row['columns'].pop()
            if error == 'extra': row['columns'].append(['AttendanceCorrectionStep','note','UPDATE',True])
            if error == 'view-alter': row['views'][0][3] = 'UPDATE'
            if error == 'view-delete': row['views'].pop()
            if error == 'view-public': row['views'][0][1] = 0
            if error == 'executor': row['execute'].append([oid, 10, 'EXECUTE', False])
            if error == 'delegate': row['columns'][0][-1] = False
            if error in ('public', 'caller', 'untrusted'):
                row['execute'].append([{'public':0, 'caller':20101, 'untrusted':20104}[error], oid, 'EXECUTE', False])
            with self.assertRaisesRegex(RuntimeError, 'REVIEW_EXECUTOR_SCOPE_REJECTED'):
                exec(setup, self.scope)
            self.assertNotIn('reviewScopeVerified', self.scope['receipt'])

    def test_closeout_drift_fails_even_after_resource_disposal(self):
        for drift in ('role', 'privilege'):
            self.reset_fixture()
            exec(setup, self.scope)
            if drift == 'role': self.rows['closeout-identity']['roles'][executor] += 1
            else: self.rows['closeout-executor-access']['execute'][0][-1] = True
            exec(close, self.scope)
            self.assertEqual(self.scope['cleanup']['status'], 'FAIL_REVIEW_CLOSEOUT')
            self.assertFalse(self.scope['cleanup']['sealed']['reviewVerified'])
            self.assertEqual(self.calls[-1], 'no-socket-volumes')
            self.assertIn('no-containers', self.calls)

    def test_result_and_exit_code_report_review_closeout_or_cleanup_failure(self):
        for failure in ('review-closeout', 'cleanup-error'):
            with self.subTest(failure=failure):
                self.reset_fixture()
                exec(setup, self.scope)
                self.scope['receipt'].update(status='PASS_REAL_AUTHENTICATION_AND_REGRESSION_SHARD')
                if failure == 'review-closeout':
                    self.rows['closeout-identity']['roles'][executor] += 1
                else:
                    self.docker_failures.add('pg-remove')
                self.assertEqual(self.finish_scope(), 1)
                result = self.saved['RESULT.json']
                self.assertEqual(result['status'], 'FAIL')
                self.assertIsNotNone(result.get('error'))
                self.assertTrue(result['error']['safeReason'])
                self.assertEqual(result['cleanup']['status'],
                    'FAIL_REVIEW_CLOSEOUT' if failure == 'review-closeout'
                    else 'UNKNOWN_REQUIRES_INSPECTION_NO_REPLAY')
                self.assertEqual(self.saved['CLEANUP.json'], result['cleanup'])

    def test_normal_pass_serializes_pass_and_exits_zero(self):
        self.reset_fixture()
        exec(setup, self.scope)
        self.scope['receipt'].update(status='PASS_REAL_AUTHENTICATION_AND_REGRESSION_SHARD')
        self.assertEqual(self.finish_scope(), 0)
        result = self.saved['RESULT.json']
        self.assertEqual(result['status'], 'PASS_REAL_AUTHENTICATION_AND_REGRESSION_SHARD')
        self.assertNotIn('error', result)
        self.assertEqual(result['cleanup']['status'], 'PASS')
        self.assertTrue(result['cleanup']['sealed']['reviewVerified'])
        self.assertEqual(self.saved['CLEANUP.json'], result['cleanup'])

    def test_first_main_error_is_not_replaced_by_cleanup_failure(self):
        self.reset_fixture()
        exec(setup, self.scope)
        self.fail_main('FIRST_MAIN_FAILURE')
        self.docker_failures.add('pg-remove')
        self.assertEqual(self.finish_scope(), 1)
        result = self.saved['RESULT.json']
        self.assertEqual(result['status'], 'FAIL')
        self.assertEqual(result['error'],
                         {'type': 'RuntimeError', 'safeReason': 'FIRST_MAIN_FAILURE'})
        self.assertEqual(result['cleanup']['status'], 'UNKNOWN_REQUIRES_INSPECTION_NO_REPLAY')

    def test_review_closeout_error_precedes_later_disposal_failure(self):
        self.reset_fixture()
        exec(setup, self.scope)
        self.scope['receipt'].update(status='PASS_REAL_AUTHENTICATION_AND_REGRESSION_SHARD')
        self.rows['closeout-identity']['roles'][executor] += 1
        self.docker_failures.add('pg-remove')
        self.assertEqual(self.finish_scope(), 1)
        result = self.saved['RESULT.json']
        self.assertEqual(result['status'], 'FAIL')
        self.assertEqual(result['error']['safeReason'], 'FIXTURE_IDENTITY_CHANGED')
        self.assertEqual(result['cleanup']['status'], 'UNKNOWN_REQUIRES_INSPECTION_NO_REPLAY')

    def test_accepts_only_exact_reviewed_183_install(self):
        self.assertEqual(self.scope['REVIEW_MIGRATION'], '20270101031900_trusted_correction_review')
        self.assertEqual(self.scope['REVIEW_MIGRATION_SHA256'],
                         'c8590597a13a0a1fd57b2ecdf8e8d762dfbbc49473a3833f87dd9e5576d85773')
        source_install, expected_sources = install_183, sources_183
        for shard in ('d7', 'remaining'):
            with self.subTest(shard=shard):
                self.reset_fixture()
                self.scope['args'].regression_shard = shard
                self.scope['verified_migration_sources'] = (
                    lambda _, value=expected_sources: copy.deepcopy(value))
                self.scope['migration_install_sql'] = lambda _, value=source_install: value
                exec(setup, self.scope)
                self.assertEqual(self.saved['REVIEW-EXECUTOR.json'],
                                 dict(name=executor, oid=oid, initiallyEmpty=True))
                self.assertEqual(self.writes, ['CREATE ROLE '+executor+' NOLOGIN NOINHERIT '
                    'NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS '
                    'PASSWORD NULL;', source_install])
                self.assertEqual(self.calls[-4:], ['REVIEW-EXECUTOR.json', 'install-migrations',
                    'installed-identity', 'installed-executor-access'])
                exec(close, self.scope)
                self.assertTrue(self.scope['cleanup']['sealed']['reviewVerified'])
                self.assertEqual(self.scope['cleanup']['status'], 'PASS')

    def test_rejects_non_exact_or_forged_install_sources_before_create(self):
        tampered_reviewed = parts_183[-2].replace('COMMIT;\n', 'COMMIT; \n', 1)
        tampered_optional = part_184.replace('42','43',1)
        forged_marker = parts_183[-2].replace('\\echo ', '\\echo  ', 1)
        cases = {
            'missing': '\n'.join(parts_183[:-2] + parts_183[-1:]),
            'reordered': '\n'.join(parts_183[:-2] + [parts_183[-1], parts_183[-2]]),
            'duplicated': install_183 + '\n' + parts_183[-1],
            'tampered-reviewed': '\n'.join(parts_183[:-2] + [tampered_reviewed, parts_183[-1]]),
            'tampered-optional': install_184.replace(part_184, tampered_optional),
            'extra-prefix': 'SELECT 1;\n' + install_183,
            'extra-between': install_183.replace('\n' + parts_183[1], '\nSELECT 1;\n' + parts_183[1], 1),
            'extra-suffix': install_183 + '\nSELECT 1;',
            'arbitrary-tail': install_183 + '\n\\echo 20270101140000_unreviewed\nSELECT 1;\n',
            'renamed-tail': install_184.replace(optional_migration, '20990101130000_unreviewed', 1),
            'forged-marker': '\n'.join(parts_183[:-2] + [forged_marker, parts_183[-1]]),
            'forged-inside-sql': install_184.replace(parts_183[0],
                parts_183[0] + '\n\\echo ' + optional_migration + '\n', 1),
        }
        self.assertNotEqual(tampered_reviewed, parts_183[-2])
        self.assertNotEqual(tampered_optional, part_184)
        self.assertNotEqual(forged_marker, parts_183[-2])
        for label, value in cases.items():
            with self.subTest(label=label):
                self.reset_fixture()
                self.scope['migration_install_sql'] = lambda _, value=value: value
                with self.assertRaisesRegex(RuntimeError, 'REVIEW_INSTALL_SOURCE_REJECTED'):
                    exec(setup, self.scope)
                self.assertEqual(self.calls, ['identity', 'IDENTITY.json'])
                self.assertEqual(self.writes, [])

    def test_unapproved_tail_and_truncated_reviewed_source_are_both_rejected(self):
        # The reviewed 183rd source cannot be omitted, even with its joining newline.
        self.scope['migration_install_sql'] = lambda _: '\n'.join(parts_183[:-1])
        with self.assertRaisesRegex(RuntimeError, '^REVIEW_INSTALL_SOURCE_REJECTED$'):
            exec(setup, self.scope)
        self.assertEqual(self.writes, [])
        truncated_184 = install_184.replace('\n' + part_184, '')
        self.assertEqual(truncated_184, install_183)
        cases = {
            'unapproved-extra': install_184,
            'entire-last-segment-and-join': truncated_184,
            'reordered': '\n'.join(parts_184[:-2] + [parts_184[-1], parts_184[-2]]),
            'tampered': install_184.replace(part_184, part_184.replace('42', '44', 1)),
            'extra-suffix': install_184 + '\nSELECT 1;',
            'extra-between': install_184.replace('\n' + parts_184[1],
                '\nSELECT 1;\n' + parts_184[1], 1),
        }
        for label, value in cases.items():
            with self.subTest(label=label):
                self.reset_fixture()
                self.scope['verified_migration_sources'] = lambda _: copy.deepcopy(sources_184)
                self.scope['migration_install_sql'] = lambda _, value=value: value
                with self.assertRaisesRegex(RuntimeError, '^REVIEW_INSTALL_SOURCE_REJECTED$'):
                    exec(setup, self.scope)
                self.assertEqual(self.calls, ['identity', 'IDENTITY.json'])
                self.assertEqual(self.writes, [])
                self.assertNotIn('install-migrations', self.calls)

    def test_query_parses_only_json_and_rejects_psql_boolean_text(self):
        query_node, = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'query']
        outputs = []
        def sql(text, stem, **kw):
            assert text.startswith('BEGIN READ ONLY; SET LOCAL search_path=pg_catalog;\n')
            assert text.endswith('\nCOMMIT;')
            return SimpleNamespace(stdout=outputs.pop(0))
        scope = dict(json=json, sql=sql)
        exec(part([query_node]), scope)
        for raw, expected in [('true', True), ('false', False), ('{"empty": true}', {'empty': True})]:
            with self.subTest(raw=raw):
                outputs.append(raw)
                actual = scope['query']('SELECT 1;', 'probe')
                self.assertEqual(actual, expected)
                self.assertIs(type(actual), type(expected))
        for raw in ('t', 'f', '', 'yes', 'TRUE'):
            with self.subTest(rejected=raw):
                outputs.append(raw)
                with self.assertRaises(ValueError):
                    scope['query']('SELECT 1;', 'probe')
        for raw, expected in [('1', 1), ('"true"', 'true'), ('null', None)]:
            with self.subTest(non_bool=raw):
                outputs.append(raw)
                actual = scope['query']('SELECT 1;', 'probe')
                self.assertEqual(actual, expected)
                self.assertIsNot(type(actual), bool)

    def test_executor_empty_serializes_json_and_rejects_illegal_values(self):
        for label, raw, error in [
            ('psql-raw-t', 't', json.JSONDecodeError),
            ('psql-raw-f', 'f', json.JSONDecodeError),
            ('empty-output', '', json.JSONDecodeError),
            ('json-false', 'false', RuntimeError),
            ('json-string-true', '"true"', RuntimeError),
            ('json-number-one', '1', RuntimeError),
            ('json-object', '{"empty": true}', RuntimeError),
        ]:
            with self.subTest(label=label):
                self.reset_fixture()
                self.raw_override = {'executor-empty': raw}
                with self.assertRaises(error) as caught:
                    exec(setup, self.scope)
                if error is RuntimeError:
                    self.assertEqual(str(caught.exception), 'REVIEW_EXECUTOR_NOT_EMPTY')
                self.assertIn('to_jsonb(', self.sql['executor-empty'])
                self.assertIn('sealed-review-executor', self.calls)
                self.assertNotIn('REVIEW-EXECUTOR.json', self.calls)
                self.assertNotIn('install-migrations', self.calls)
                self.assertEqual(len(self.writes), 1)

    def test_executor_empty_real_psql_shape_reaches_install(self):
        self.reset_fixture()
        exec(setup, self.scope)
        self.assertIn('to_jsonb(', self.sql['executor-empty'])
        self.assertIn('REVIEW-EXECUTOR.json', self.calls)
        self.assertEqual(self.saved['REVIEW-EXECUTOR.json'],
                         dict(name=executor, oid=oid, initiallyEmpty=True))
        self.assertIn('install-migrations', self.calls)
        self.assertEqual(len(self.writes), 2)

    def test_executor_empty_malformed_output_keeps_first_error_and_cleanup(self):
        self.reset_fixture()
        self.raw_override = {'executor-empty': 't'}
        try:
            exec(setup, self.scope)
        except BaseException as error:
            self.scope['error'] = error
            exec(main_failure, self.scope)
        else:
            self.fail('malformed executor-empty output was accepted')
        self.assertEqual(self.finish_scope(), 1)
        result = self.saved['RESULT.json']
        self.assertEqual(result['status'], 'FAIL')
        self.assertEqual(result['error']['type'], 'JSONDecodeError')
        self.assertEqual(result['cleanup']['status'], 'PASS')
        self.assertTrue(result['cleanup']['sealed']['rolesSealed'])
        self.assertNotIn('install-migrations', self.calls)

unittest.main(argv=['fixture'])
`;

it('keeps the five-role binding and verifies the isolated review executor in both shards', () => {
  execFileSync('python3', ['-B', '-c', probe, resolve('.')], {
    encoding: 'utf8',
    timeout: 12000,
  });
});
