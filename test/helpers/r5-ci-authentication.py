"""One disposable, loopback-only PG16 authentication/qualification fixture.

No existing database, port publication, persistent volume or credentials. The
only expected catalogs come from checksum-pinned repository source. Passwords
exist in controller RAM and stdin pipes only; never argv/env/files/output.
"""
from pathlib import Path
from datetime import datetime, timezone, timedelta
import argparse
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import time
from urllib.parse import quote
from r5_ci_resources import memory_admission
from migration_inventory import migration_install_sql, verified_migration_sources

PG_IMAGE_REF = 'postgres@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea'
NODE_IMAGE = 'node@sha256:e7add2a490bb17d97b485b8641bd88455fff7839ade0f5eba493c3508124d413'
DB = 'app_test_r5_setmat_20261029_q1'
ROLES = ['r5_boundary_owner_h7c6', 'r5_boundary_caller_h7c6', 'r5_mat_writer_20261029_q1',
         'r5_human_queue_login_20261030_q1', 'r5_untrusted_caller_login_20261030_q1']
REVIEW_EXECUTOR = 'r5_review_executor_20270101'
REVIEW_MIGRATION = '20270101031900_trusted_correction_review'
REVIEW_MIGRATION_SHA256 = 'c8590597a13a0a1fd57b2ecdf8e8d762dfbbc49473a3833f87dd9e5576d85773'
REVIEW_INSTALL_SOURCE_DIGESTS = {
    '00d7a09ba6eac83280cddd392ea988440bced42e956d33baa6989858a89d7604': 183,
}
DOCKER = ['docker', '--host=unix:///var/run/docker.sock']
# The original combined 3.5GiB fixture ceiling is unchanged. PG now has room
# for schema/data/WAL; Node's smaller share still bounds each serial Jest run.
PG_MEMORY_BYTES = 1536 * 1024**2
NODE_MEMORY_BYTES = 2 * 1024**3
PG_DATA_TMPFS_BYTES = 1024**3
FIXTURE_MEMORY_BUDGET_BYTES = 3584 * 1024**2
# PG16's default WAL checkpoint target alone equals the whole data tmpfs.
# These smaller targets belong only to this disposable postmaster. WAL still
# has a soft limit, and durability, business timeouts and container caps stay on.
PG_MAX_WAL_BYTES = 128 * 1024**2
PG_MIN_WAL_BYTES = 32 * 1024**2
parser = argparse.ArgumentParser()
parser.add_argument('--checkout', required=True)
parser.add_argument('--evidence', required=True)
parser.add_argument('--campaign', required=True)
parser.add_argument('--regressions', action='store_true')
parser.add_argument('--regression-shard', choices=('d7', 'remaining'))
args = parser.parse_args()
if args.regression_shard and not args.regressions:
    parser.error('--regression-shard requires --regressions')
repo = Path(args.checkout).resolve()
root = Path(args.evidence).resolve()
root.mkdir(mode=0o700, parents=True, exist_ok=False)
env = os.environ.copy()
for key in ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']:
    env.pop(key, None)
name = 'r5-ci-auth-' + secrets.token_hex(5)
label = 'srvf.r5.ci-auth=' + name
started = time.monotonic()
campaign_path = Path(args.campaign).resolve()
campaign = json.loads(campaign_path.read_text())
campaign_start = datetime.fromisoformat(campaign['startedAt'])
campaign_end = datetime.fromisoformat(campaign['deadline'])
assert campaign_start.tzinfo and campaign_end.tzinfo and (campaign_end - campaign_start).total_seconds() == 1800
now = datetime.now(timezone.utc)
assert campaign_start <= now < campaign_end, 'ORIGINAL_CAMPAIGN_EXPIRED_NO_RESET'
deadline = min(started + 600, started + (campaign_end - now).total_seconds())
auth_deadline = None
cid = None
pg_image_id = None
app_cid = None
socket_volume = None
passwords = []
receipt = {'status': 'RUNNING', 'businessCalls': 0, 'existingDatabaseCalls': 0,
           'newObjectGrants': 0, 'stageLimitSeconds': 600, 'controlLimitSeconds': 1800,
           'authenticationLimitSeconds': 180, 'passwordsPersisted': False}


def stamp():
    return datetime.now(timezone.utc).isoformat()


def save(name, value):
    (root / name).write_text(json.dumps(value, indent=2) + '\n')


def clean(value):
    for secret in passwords:
        value = value.replace(secret, '[REDACTED]')
    value = re.sub(r"(?i)postgres(?:ql)?://[^\s\"'<>]+", '[REDACTED_DATABASE_URL]', value)
    value = re.sub(r'(?i)\bBearer\s+[a-z0-9._~+/-]+', 'Bearer [REDACTED]', value)
    value = re.sub(r'\beyJ[a-zA-Z0-9_-]*\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\b', '[REDACTED_JWT]', value)
    value = re.sub(r'(?i)([?&](?:sig|signature|token|access_token|key)=)[^&\s]+', r'\1[REDACTED]', value)
    return value


def regression_failure_tail(stderr, stdout):
    # Sanitize before truncating: cutting a secret first could hide its prefix
    # from the redactor. Preserve the first cause as well as the final summary;
    # fixture timing output can otherwise displace every error from the tail.
    text = clean(stderr + '\n' + stdout)
    if len(text) <= 12288:
        return text
    marker = '\n[... bounded middle omitted ...]\n'
    # This fixed test-owned record contains only closed codes, source locations
    # and timings. Keep it when verbose fixture traces occupy the middle.
    priority = '\n'.join(line.strip() for line in text.splitlines()
                         if line.strip().startswith(('[d7-main-prepare-failure] {', '[d7-main-settlement-failure] {'))
                         and len(line) <= 1536)
    priority = priority[:4096]
    prefix = priority + '\n' if priority else ''
    return prefix + text[:8192 - len(prefix)] + marker + text[-(4096 - len(marker)):]


def run(argv, stem, text=None, allow=False, cleanup=False, timeout=30, persist=True):
    limit = deadline if auth_deadline is None else min(deadline, auth_deadline)
    if not cleanup and time.monotonic() >= limit - 25:
        raise RuntimeError('RESERVE_STOP_BEFORE_' + stem)
    cap = timeout if cleanup else min(timeout, max(.1, limit - time.monotonic() - 25))
    before = time.monotonic()
    p = subprocess.run(argv, input=text, text=True, capture_output=True, env=env, timeout=cap)
    if persist:
        (root / (stem + '.stdout')).write_text(clean(p.stdout))
        (root / (stem + '.stderr')).write_text(clean(p.stderr))
    save(stem + '.result.json', {'at': stamp(), 'exitCode': p.returncode,
                                'seconds': time.monotonic() - before})
    if p.returncode and not allow:
        raise RuntimeError(stem + '_EXIT_' + str(p.returncode))
    return p


def docker(argv, stem, **kw):
    return run(DOCKER + argv, stem, **kw)


def resolve_pg_image_id():
    value = json.loads(docker(['image', 'inspect', '--format', '{{json .Id}}', PG_IMAGE_REF],
                              'resolve-pg-image-id').stdout)
    if not isinstance(value, str) or not re.fullmatch(r'sha256:[a-f0-9]{64}', value):
        raise RuntimeError('PG_IMAGE_ID_INVALID')
    return value


def pg_exit_evidence(container, stem):
    # Read Docker metadata only. No database connection, credentials or restart.
    evidence: dict[str, object] = {'status': 'UNKNOWN'}
    try:
        result = docker(['inspect', '--format', '{{json .State}}', container],
                        stem, cleanup=True, timeout=5, allow=True, persist=False)
        if result.returncode == 0:
            state = json.loads(result.stdout)
            if (type(state.get('Running')) is bool and type(state.get('OOMKilled')) is bool
                    and type(state.get('ExitCode')) is int):
                evidence = {'status': 'KNOWN', 'running': state['Running'],
                            'oomKilled': state['OOMKilled'], 'exitCode': state['ExitCode']}
        logs = docker(['logs', '--tail', '40', container], stem + '-logs',
                      cleanup=True, timeout=5, allow=True, persist=False)
        text = (logs.stdout + logs.stderr)[-1_000_000:]
        patterns = {'NO_SPACE': 'No space left on device',
                    'ALLOCATION_FAILURE': 'out of memory|Cannot allocate memory',
                    'SIGNAL_9': 'terminated by signal 9', 'PANIC': r'PANIC:'}
        evidence['logCategories'] = {
            code: sum(bool(re.search(pattern, line, re.I)) for line in text.splitlines()
                      if re.search(r'\b(?:PANIC|FATAL|ERROR|LOG):', line))
            for code, pattern in patterns.items()}
    except Exception:
        pass
    save(stem + '.json', evidence)
    return evidence


def sql(text, stem, db=DB, **kw):
    assert cid and re.fullmatch('[a-f0-9]{64}', cid)
    socket = '/run/r5-pg-socket' if args.regressions else '/tmp'
    return docker(['exec', '-i', cid, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
                   '-h', socket, '-U', 'postgres', '-d', db], stem, text=text, **kw)


def query(text, stem, **kw):
    return json.loads(sql('BEGIN READ ONLY; SET LOCAL search_path=pg_catalog;\n' + text + '\nCOMMIT;', stem, **kw).stdout)


def fixture_identity(stem: str, *, original=None, executor_oid=None, cleanup=False) -> dict:
    # Count every non-system identity in this fresh initdb, not just r5_*.
    # P and U are sealed here, before temporary authentication or after sealing.
    data = query(f"""
        WITH roles AS (
          SELECT oid, rolname,
            NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication
                 OR rolbypassrls) AND rolpassword IS NULL AND rolconnlimit = -1
            AND rolinherit = (rolname = '{ROLES[3]}')
            AND (rolname <> '{REVIEW_EXECUTOR}' OR rolvaliduntil IS NULL) AS sealed
          FROM pg_authid WHERE oid >= 16384 OR (oid <> 10 AND left(rolname, 3) <> 'pg_')
        )
        SELECT jsonb_build_object(
          'database', current_database(),
          'databaseOid', (SELECT oid::bigint FROM pg_database WHERE datname = current_database()),
          'cluster', (SELECT system_identifier::text FROM pg_control_system()),
          'roles', (SELECT jsonb_object_agg(rolname, oid::bigint) FROM roles),
          'sealed', current_setting('server_version_num')::int BETWEEN 160000 AND 169999
            AND current_user = 'postgres' AND session_user = current_user
            AND (SELECT bool_and(sealed) FROM roles)
            AND NOT EXISTS (SELECT FROM pg_db_role_setting WHERE setrole IN (SELECT oid FROM roles)),
          'edges', (SELECT jsonb_agg(jsonb_build_array(roleid::bigint, member::bigint,
                      admin_option, set_option, inherit_option, grantor::bigint) ORDER BY member)
                    FROM pg_auth_members WHERE roleid IN (SELECT oid FROM roles)
                    OR member IN (SELECT oid FROM roles) OR grantor IN (SELECT oid FROM roles)));
    """, stem, cleanup=cleanup, persist=False)
    roles = data['roles']
    expected = ROLES if original is None else [*ROLES, REVIEW_EXECUTOR]
    if (data.pop('sealed') is not True or data['database'] != DB
            or not re.fullmatch(r'[1-9][0-9]{0,19}', data['cluster'])
            or data['cluster'] in ('7695840193603043362', '7702954905055002659')
            or set(roles) != set(expected) or len(set(roles.values())) != len(expected)
            or any(type(i) is not int or not 16384 <= i <= 4294967295
                   for i in [data['databaseOid'], *roles.values()])):
        raise RuntimeError('FIXTURE_IDENTITY_REJECTED')
    edges = [[roles[ROLES[1]], roles[name], False, True, name == ROLES[3], 10]
             for name in ROLES[3:]]
    if data.pop('edges') != sorted(edges, key=lambda edge: edge[1]):
        raise RuntimeError('FIXTURE_MEMBERSHIP_REJECTED')
    if original is not None:
        oid = roles[REVIEW_EXECUTOR] if executor_oid is None else executor_oid
        if data != {**original, 'roles': {**original['roles'], REVIEW_EXECUTOR: oid}}:
            raise RuntimeError('FIXTURE_IDENTITY_CHANGED')
    return data


def provision_review_executor(identity: dict, install: str, expected_sources: list) -> int:
    # migration_install_sql already validates the complete source inventory.
    # Independently determine the expected manifest from that verified checkout
    # source, never from the manifest under test, then parse each echo boundary
    # and pin its raw bytes, directory, order and whole concatenation to the
    # exact reviewed 183 sources (including the post-review 133500 migration).
    if (env.get('GITHUB_ACTIONS') != 'true' or not args.regressions
            or args.regression_shard not in ('d7', 'remaining')):
        raise RuntimeError('REVIEW_FIXTURE_SCOPE_REJECTED')
    if (not isinstance(expected_sources, list) or not expected_sources
            or any(not isinstance(source, dict) or set(source) != {'name', 'sha256'}
                   or not isinstance(source['name'], str)
                   or not re.fullmatch(r'[0-9]{14}_[a-z0-9_]+', source['name'])
                   or not isinstance(source['sha256'], str)
                   or not re.fullmatch(r'[a-f0-9]{64}', source['sha256'])
                   for source in expected_sources)
            or any(expected_sources[i]['name'] >= expected_sources[i + 1]['name']
                   for i in range(len(expected_sources) - 1))):
        raise RuntimeError('REVIEW_INSTALL_SOURCE_REJECTED')
    expected_digest = hashlib.sha256(json.dumps(
        expected_sources, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()
    expected_count = REVIEW_INSTALL_SOURCE_DIGESTS.get(expected_digest)
    if expected_count is None or len(expected_sources) != expected_count:
        raise RuntimeError('REVIEW_INSTALL_SOURCE_REJECTED')
    if (len(expected_sources) < 2
            or expected_sources[-2] != {'name': REVIEW_MIGRATION, 'sha256': REVIEW_MIGRATION_SHA256}):
        raise RuntimeError('REVIEW_INSTALL_SOURCE_REJECTED')
    matches = list(re.finditer(r'(?m)^\\echo ([0-9]{14}_[a-z0-9_]+)\n', install))
    if not matches or matches[0].start() != 0:
        raise RuntimeError('REVIEW_INSTALL_SOURCE_REJECTED')
    sources = []
    segments = []
    for index, match in enumerate(matches):
        name = match.group(1)
        if index + 1 < len(matches):
            next_start = matches[index + 1].start()
            if next_start <= match.end() or install[next_start - 1] != '\n':
                raise RuntimeError('REVIEW_INSTALL_SOURCE_REJECTED')
            sql_text = install[match.end():next_start - 1]
        else:
            sql_text = install[match.end():]
        if not sql_text:
            raise RuntimeError('REVIEW_INSTALL_SOURCE_REJECTED')
        sources.append({'name': name,
                        'sha256': hashlib.sha256(sql_text.encode('utf-8')).hexdigest()})
        segments.append((name, sql_text))
    if ('\n'.join('\\echo ' + name + '\n' + sql_text for name, sql_text in segments) != install
            or any(sources[i]['name'] >= sources[i + 1]['name']
                   for i in range(len(sources) - 1))):
        raise RuntimeError('REVIEW_INSTALL_SOURCE_REJECTED')
    source_digest = hashlib.sha256(json.dumps(
        sources, sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()
    if sources != expected_sources or source_digest != expected_digest:
        raise RuntimeError('REVIEW_INSTALL_SOURCE_REJECTED')
    sql(f'CREATE ROLE {REVIEW_EXECUTOR} NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB '
        'NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL;', 'sealed-review-executor')
    oid = fixture_identity('executor-identity', original=identity)['roles'][REVIEW_EXECUTOR]
    # psql -qAt prints a raw SQL boolean as t/f, which json.loads rejects.
    # Serialize the check as JSON so query() keeps its strict JSON contract;
    # never coerce arbitrary non-empty text into a truth value.
    empty = query(f"""
        SELECT to_jsonb(
          NOT EXISTS (SELECT FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass
                      AND refobjid = {oid})
          AND NOT has_schema_privilege({oid}::oid, 'public', 'CREATE')
          AND has_schema_privilege({oid}::oid, 'public', 'USAGE')
        );
    """, 'executor-empty')
    if type(empty) is not bool or empty is not True:
        raise RuntimeError('REVIEW_EXECUTOR_NOT_EMPTY')
    return oid


def verify_review_install(identity: dict, executor_oid: int, *, cleanup=False) -> None:
    stage = 'closeout' if cleanup else 'installed'
    fixture_identity(stage + '-identity', original=identity, executor_oid=executor_oid,
                     cleanup=cleanup)
    # Only catalog reads as bootstrap. The original C preflight, independently
    # compiled catalogs and authenticated P/U transactions remain mandatory.
    actual = query(f"""
        WITH r AS (SELECT oid FROM pg_roles WHERE rolname = '{REVIEW_EXECUTOR}'),
        v AS (SELECT oid, relowner, relname, relacl, reloptions FROM pg_class
              WHERE relnamespace = 'public'::regnamespace AND relkind='v'
              AND relname IN ('r5_review_lookup','r5_review_append')),
        f AS (SELECT oid, proowner, prosecdef, proacl FROM pg_proc WHERE oid =
              'public.r5_review_completed(text,text,text,text,jsonb)'::regprocedure)
        SELECT jsonb_build_object(
          'confined', r.oid = {executor_oid} AND f.proowner = 10 AND NOT f.prosecdef
            AND NOT has_function_privilege(r.oid,f.oid,'EXECUTE')
            AND (SELECT count(*) FROM v WHERE relowner=r.oid)=2
            AND NOT EXISTS (SELECT FROM v JOIN pg_attribute a ON a.attrelid=v.oid
                WHERE a.attnum>0 AND (a.attisdropped OR a.attacl IS NOT NULL))
            AND NOT EXISTS (SELECT FROM v WHERE NOT coalesce(reloptions @> ARRAY['security_barrier=true'],false)
                OR (relname='r5_review_append' AND NOT coalesce(reloptions @> ARRAY['check_option=local'],false)))
            AND NOT has_schema_privilege(r.oid, 'public', 'CREATE')
            AND has_schema_privilege(r.oid, 'public', 'USAGE')
            AND NOT EXISTS (
              SELECT FROM pg_shdepend d WHERE d.refclassid = 'pg_authid'::regclass
              AND d.refobjid = r.oid AND NOT (
                d.dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND (
                  (d.deptype = 'o' AND d.classid = 'pg_class'::regclass AND d.objid IN (SELECT oid FROM v)
                   AND d.objsubid = 0) OR
                  (d.deptype = 'a' AND d.classid = 'pg_class'::regclass AND d.objsubid > 0))))
            AND NOT EXISTS (
              SELECT FROM pg_class t WHERE t.relnamespace = 'public'::regnamespace
              AND t.relkind IN ('r','v','m','p','f')
              AND has_table_privilege(r.oid, t.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')),
          'views', (SELECT jsonb_agg(jsonb_build_array(v.relname, g.grantee::bigint, g.grantor::bigint,
                        g.privilege_type, g.is_grantable) ORDER BY v.relname)
                    FROM v CROSS JOIN LATERAL aclexplode(v.relacl) g),
          'execute', (SELECT jsonb_agg(jsonb_build_array(g.grantee::bigint, g.grantor::bigint,
                         g.privilege_type, g.is_grantable) ORDER BY g.grantee)
                      FROM aclexplode(f.proacl) g),
          'clients', (SELECT bool_and(
              has_function_privilege(c.oid, f.oid, 'EXECUTE') = (c.rolname = '{ROLES[3]}')
              AND NOT pg_has_role(c.oid, r.oid, 'SET')
              AND NOT has_any_column_privilege(c.oid, 'public."AttendanceCorrectionStep"', 'SELECT,INSERT,UPDATE,REFERENCES')
              AND NOT has_table_privilege(c.oid, 'public."AttendanceCorrectionStep"', 'DELETE,TRUNCATE,TRIGGER')
              AND NOT has_any_column_privilege(c.oid, 'public.member_organization_memberships', 'SELECT,INSERT,UPDATE,REFERENCES')
              AND NOT has_any_column_privilege(c.oid, 'public."Member"', 'UPDATE')
              AND NOT has_any_column_privilege(c.oid, 'public."User"', 'UPDATE')
              AND NOT has_any_column_privilege(c.oid, 'public."Organization"', 'UPDATE'))
            FROM pg_roles c WHERE c.rolname IN ('{ROLES[1]}','{ROLES[3]}','{ROLES[4]}')),
          'columns', (SELECT jsonb_agg(jsonb_build_array(t.relname, a.attname, g.privilege_type,
                        g.grantee = r.oid AND g.grantor = t.relowner AND NOT g.is_grantable
                        AND t.relnamespace = 'public'::regnamespace AND NOT a.attisdropped))
            FROM pg_attribute a JOIN pg_class t ON t.oid = a.attrelid
            CROSS JOIN LATERAL aclexplode(a.attacl) g
            WHERE g.grantee = r.oid OR (g.grantee = 0 AND t.relnamespace = 'public'::regnamespace)))
        FROM r, f;
    """, stage + '-executor-access', cleanup=cleanup, persist=False)
    reads = {
        'Member': 'id status deletedAt',
        'User': 'id memberId status deletedAt',
        'Organization': 'id status deletedAt',
        'member_organization_memberships': 'memberId organizationId membershipType status deletedAt startedAt endedAt',
        'AttendanceCorrectionStep': 'correctionRequestId baseSettlementVersionId activityId settlementRunId '
                                    'baseClosureRevision requestVersion previousVersion previousAction stageCode '
                                    'actionCode runStatus actorUserId actorMemberId operationHash note createdAt',
    }
    columns = [[table, col, 'SELECT', True] for table, fields in reads.items() for col in fields.split()]
    columns += [[table, 'id', 'UPDATE', True] for table in
                ('Member', 'User', 'Organization')]
    columns += [['AttendanceCorrectionStep', col, 'INSERT', True]
                for col in reads['AttendanceCorrectionStep'].split()]
    queue_oid = identity['roles'][ROLES[3]]
    execute = [[queue_oid, 10, 'EXECUTE', False]]
    views = [['r5_review_append', queue_oid, executor_oid, 'INSERT', False],
             ['r5_review_lookup', queue_oid, executor_oid, 'SELECT', False]]
    if (actual['confined'] is not True or actual['clients'] is not True
            or actual['views'] != views or actual['execute'] != execute
            or sorted(actual['columns'] or []) != sorted(columns)):
        raise RuntimeError('REVIEW_EXECUTOR_SCOPE_REJECTED')


def probe(data, stem, **kw):
    # A separate container shares ONLY this new PG's isolated network namespace.
    return docker(['exec', '-i', app_cid, 'node', '-r', './node_modules/ts-node/register/transpile-only',
                   'test/helpers/r5-ci-auth-probe.ts'], stem, text=json.dumps(data), timeout=40, **kw)


def authenticated(role, password, db, text, stem, allow=False):
    url = 'postgresql://' + role + ':' + quote(password, safe='') + '@127.0.0.1:5432/' + db
    command = '\\connect ' + url + '\n' + text + '\n'
    return docker(['exec', '-i', cid, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
                   '-h', '/run/r5-pg-socket' if args.regressions else '/tmp', '-U', 'postgres', '-d', 'postgres'], stem,
                  text=command, allow=allow, timeout=10)


review_binding = None
try:
    review_binding = None
    assert PG_MEMORY_BYTES + NODE_MEMORY_BYTES == FIXTURE_MEMORY_BUDGET_BYTES
    assert PG_DATA_TMPFS_BYTES < PG_MEMORY_BYTES
    assert 0 < PG_MIN_WAL_BYTES <= PG_MAX_WAL_BYTES < PG_DATA_TMPFS_BYTES
    free = shutil.disk_usage(repo).free
    memory = memory_admission()
    save('ADMISSION.json', {'diskFreeBytes': free, **memory,
                           'pgCpu': 1, 'pgMemoryBytes': PG_MEMORY_BYTES,
                           'nodeCpu': 1, 'nodeMemoryBytes': NODE_MEMORY_BYTES, 'pidsPerContainer': 128,
                           'dataTmpfsBytes': PG_DATA_TMPFS_BYTES,
                           'maxWalBytes': PG_MAX_WAL_BYTES, 'minWalBytes': PG_MIN_WAL_BYTES,
                           'combinedMemoryBudgetBytes': FIXTURE_MEMORY_BUDGET_BYTES})
    assert free > 10 * 1024**3, 'DISK_ADMISSION_REJECTED_GT_10GIB'
    assert memory['memoryAvailableBytes'] > 4 * 1024**3, 'MEMORY_ADMISSION_REJECTED_GT_4GIB'
    source_paths = ['test/helpers/r5-ci-authentication.py', 'test/helpers/r5_ci_resources.py',
                    'test/helpers/r5-ci-auth-probe.ts', 'test/helpers/r5-ci-source-binding.ts',
                    'test/helpers/migration_inventory.py', 'test/helpers/migration-inventory.ts',
                    'test/fixtures/r5-ci-source-catalog.json', 'test/r5-authenticated-ci-suites.json']
    save('EXECUTION-SOURCE.json', {p: hashlib.sha256((repo / p).read_bytes()).hexdigest()
                                 for p in source_paths})
    assert not docker(['ps', '-aq', '--filter', 'label=srvf.r5.ci-auth'], 'other-fixture-preflight').stdout.strip()
    pg_image_id = resolve_pg_image_id()
    save('WINDOW.json', {'startedAt': stamp(), 'stageLimitSeconds': 600,
                         'controlLimitSeconds': 1800, 'authenticationLimitSeconds': 180,
                         'campaign': campaign, 'claim': name})
    fd = os.open(root / 'EXECUTED-CLAIM.json', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump({'name': name, 'at': stamp()}, f)
    socket = '/run/r5-pg-socket' if args.regressions else '/tmp'
    socket_mount = []
    if args.regressions:
        # Only a 1MiB socket tmpfs, never PG data or credentials. This exposes
        # the existing bootstrap Unix endpoint solely to the trusted arrange
        # fixture. N/P stay on independently authenticated loopback TCP.
        socket_volume = name + '-socket'
        docker(['volume', 'create', '--label', label, '--driver', 'local',
                '--opt', 'type=tmpfs', '--opt', 'device=tmpfs',
                '--opt', 'o=size=1048576,uid=70,gid=70,mode=0700', socket_volume], 'socket-tmpfs-create')
        socket_mount = ['--mount', 'type=volume,source=' + socket_volume + ',target=' + socket]
    hba = ('local all postgres trust\nlocal all all reject\n'
           'host ' + DB + ' ' + ','.join(ROLES[3:]) + ' 127.0.0.1/32 scram-sha-256\n'
           'host all all 0.0.0.0/0 reject\nhost all all ::0/0 reject\n')
    shell = ('mkdir -p /var/lib/postgresql/data; chown postgres:postgres /var/lib/postgresql/data; '
             'chmod 700 /var/lib/postgresql/data; '
             'su-exec postgres initdb -D /var/lib/postgresql/data --username=postgres '
             '--auth-local=trust --auth-host=reject >/tmp/initdb.log; '
             "printf '%s' '" + hba + "' > /var/lib/postgresql/data/pg_hba.conf; "
             'chown postgres:postgres /var/lib/postgresql/data/pg_hba.conf; '
             'exec su-exec postgres postgres -D /var/lib/postgresql/data '
             '-c max_wal_size=' + str(PG_MAX_WAL_BYTES // 1024**2) + 'MB '
             '-c min_wal_size=' + str(PG_MIN_WAL_BYTES // 1024**2) + 'MB '
             '-c listen_addresses=127.0.0.1 -c unix_socket_directories=' + socket)
    cid = docker(['run', '--detach', '--pull=never', '--name', name, '--label', label,
                  '--network', 'none', '--cpus', '1', '--memory', str(PG_MEMORY_BYTES), '--pids-limit', '128',
                  '--tmpfs', '/var/lib/postgresql/data:rw,size=' + str(PG_DATA_TMPFS_BYTES), *socket_mount, '--entrypoint', '/bin/sh',
                  pg_image_id, '-ceu', shell], 'create-pg').stdout.strip()
    assert re.fullmatch('[a-f0-9]{64}', cid)
    receipt['containerId'] = cid
    for i in range(60):
        if docker(['exec', cid, 'pg_isready', '-h', socket, '-U', 'postgres'],
                  'ready-' + str(i), allow=True, timeout=2).returncode == 0:
            break
        time.sleep(.1)
    else:
        raise RuntimeError('PG_NOT_READY')
    mounts = json.loads(docker(['inspect', '--format', '{{json .Mounts}}', cid], 'mounts').stdout)
    tmpfs = json.loads(docker(['inspect', '--format', '{{json .HostConfig.Tmpfs}}', cid], 'tmpfs').stdout)
    network = json.loads(docker(['inspect', '--format', '{{json .HostConfig.NetworkMode}}', cid], 'network').stdout)
    ports = json.loads(docker(['inspect', '--format', '{{json .HostConfig.PortBindings}}', cid], 'ports').stdout)
    fs = docker(['exec', cid, 'stat', '-f', '-c', '%T', '/var/lib/postgresql/data'], 'filesystem').stdout.strip()
    assert network == 'none' and not ports and fs == 'tmpfs'
    assert list(tmpfs) == ['/var/lib/postgresql/data']
    assert all(m['Type'] == 'tmpfs' or (args.regressions and m['Type'] == 'volume' and
               m['Name'] == socket_volume and m['Destination'] == socket) for m in mounts)
    if socket_volume:
        opts = json.loads(docker(['volume', 'inspect', '--format', '{{json .Options}}', socket_volume], 'socket-tmpfs-options').stdout)
        assert opts == {'type': 'tmpfs', 'device': 'tmpfs', 'o': 'size=1048576,uid=70,gid=70,mode=0700'}
        assert docker(['exec', cid, 'stat', '-f', '-c', '%T', socket], 'socket-filesystem').stdout.strip() == 'tmpfs'
    save('ISOLATION.json', {'network': network, 'ports': ports, 'mounts': mounts, 'tmpfs': tmpfs, 'filesystem': fs})
    sql('CREATE DATABASE ' + DB + ';', 'create-db', db='postgres')
    storage_settings = query("SELECT jsonb_build_object('maxWalBytes',pg_size_bytes(current_setting('max_wal_size')),'minWalBytes',pg_size_bytes(current_setting('min_wal_size')),'fsync',current_setting('fsync'),'fullPageWrites',current_setting('full_page_writes'),'synchronousCommit',current_setting('synchronous_commit'));", 'pg-storage-settings')
    assert storage_settings == {'maxWalBytes': PG_MAX_WAL_BYTES, 'minWalBytes': PG_MIN_WAL_BYTES,
                                'fsync': 'on', 'fullPageWrites': 'on', 'synchronousCommit': 'on'}
    docker(['exec', cid, 'stat', '-f', '-c', '%S %b %f %a', '/var/lib/postgresql/data'], 'data-tmpfs-capacity')
    roles_sql = ['BEGIN;']
    for role in ROLES:
        inherit = 'INHERIT' if role == ROLES[3] else 'NOINHERIT'
        roles_sql.append(f'CREATE ROLE {role} NOLOGIN {inherit} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL;')
    for role, inherit in [(ROLES[3], 'TRUE'), (ROLES[4], 'FALSE')]:
        roles_sql.extend(f'GRANT {ROLES[1]} TO {role} WITH {option} {value};'
                         for option, value in [('SET', 'TRUE'), ('INHERIT', inherit), ('ADMIN', 'FALSE')])
    roles_sql.extend(['COMMIT;'])
    sql('\n'.join(roles_sql), 'sealed-roles')
    identity = fixture_identity('identity')
    save('IDENTITY.json', identity)
    install = migration_install_sql(repo)
    expected_sources = verified_migration_sources(repo)
    executor_oid = provision_review_executor(identity, install, expected_sources)
    review_binding = (identity, executor_oid)
    receipt['reviewExecutor'] = {'name': REVIEW_EXECUTOR, 'oid': executor_oid, 'initiallyEmpty': True}
    save('REVIEW-EXECUTOR.json', receipt['reviewExecutor'])
    sql(install, 'install-migrations', timeout=80)
    verify_review_install(identity, executor_oid)
    receipt['reviewScopeVerified'] = True
    negative = sql('\\set VERBOSITY verbose\nSET ROLE ' + ROLES[1] + '; SELECT public.r5_correction_boundary_preflight();', 'default-null', allow=True)
    assert negative.returncode == 3 and '55000: materialization catalog pins are not bound' in negative.stderr
    app_cid = docker(['run', '--detach', '--pull=never', '--name', name + '-app', '--label', label,
                      '--network', 'container:' + cid, '--cpus', '1', '--memory', str(NODE_MEMORY_BYTES), '--pids-limit', '128',
                      '--mount', 'type=bind,src=' + str(repo) + ',dst=' + str(repo) + ',readonly',
                      *(['--mount', 'type=volume,source=' + socket_volume + ',target=' + socket + ',readonly'] if socket_volume else []),
                      '--workdir', str(repo), NODE_IMAGE, 'node', '-e', 'setInterval(()=>{},1000)'], 'create-node').stdout.strip()
    app_env = json.loads(docker(['inspect', '--format', '{{json .Config.Env}}', app_cid], 'node-environment').stdout)
    assert not {'DATABASE_URL', 'HUMAN_CORRECTION_DATABASE_URL', 'CONTRIBUTION_SHADOW_DATABASE_URL'} & {
        value.partition('=')[0] for value in app_env
    }, 'NODE_FIXTURE_MUST_NOT_INHERIT_DATABASE_URLS'
    built = json.loads(probe({'mode': 'build', 'identity': identity}, 'build-source').stdout)
    for section, query_file in [('base', 'r5-setmat-catalog-query.sql'), ('supplemental', 'r5-setmat-async-job-catalog.sql')]:
        actual = query((repo / 'test/helpers' / query_file).read_text(), section + '-catalog')
        expected = built[section]
        if actual != expected:
            save('CATALOG-MISMATCH.json', {'section': section, 'expected': expected, 'actual': actual})
            raise RuntimeError('SOURCE_CATALOG_MISMATCH_' + section)
    install_hash = hashlib.sha256(json.dumps({'sourceCatalogSha256': built['catalogSha256'], 'identity': identity}, sort_keys=True).encode()).hexdigest()
    sql('BEGIN;\n' + built['ddl'] + '\nSELECT pg_current_xact_id()::text; COMMIT;', 'bind-source')
    sql('BEGIN READ ONLY; SET LOCAL ROLE ' + ROLES[1] + '; SELECT public.r5_correction_boundary_preflight(); COMMIT;', 'bound-caller')
    passwords = [secrets.token_hex(32), secrets.token_hex(32)]
    auth_started = datetime.now(timezone.utc)
    auth_deadline = time.monotonic() + 180
    expires = campaign_end.isoformat()
    save('AUTH-WINDOW.json', {'startedAt': auth_started.isoformat(), 'deadline': (auth_started + timedelta(seconds=180)).isoformat(), 'limitSeconds': 180})
    changes = ['BEGIN;', "SET LOCAL log_statement='none';", "SET LOCAL log_min_error_statement='panic';", 'SET LOCAL log_parameter_max_length_on_error=0;']
    changes.extend(f"ALTER ROLE {role} LOGIN PASSWORD '{password}' VALID UNTIL '{expires}';" for role, password in zip(ROLES[3:], passwords))
    changes.append('COMMIT;')
    sql('\n'.join(changes), 'temporary-enable', persist=False)
    cases = []
    for role, password in zip(ROLES[3:], passwords):
        value = authenticated(role, password, DB, "SELECT jsonb_build_object('session',session_user,'current',current_user,'pid',pg_backend_pid(),'address',host(inet_client_addr()),'database',current_database());", role + '-ok')
        profile = json.loads(value.stdout)
        assert profile['session'] == profile['current'] == role and profile['address'] == '127.0.0.1' and profile['database'] == DB, 'REAL_AUTH_PROFILE_' + role
        cases.append({'case': role + '-real-scram', 'pass': True, 'profile': profile})
        save('AUTH-CASES.json', cases)
        bad = authenticated(role, password + 'bad', DB, 'SELECT 1;', role + '-wrong-password', allow=True)
        assert bad.returncode != 0 and 'password authentication failed' in bad.stderr, 'WRONG_PASSWORD_REJECTION_' + role
        cases.append({'case': role + '-wrong-password-rejected', 'pass': True})
        other = authenticated(role, password, 'postgres', 'SELECT 1;', role + '-wrong-db', allow=True)
        assert other.returncode != 0 and 'pg_hba.conf rejects connection' in other.stderr, 'CROSS_DATABASE_REJECTION_' + role
        cases.append({'case': role + '-other-db-rejected', 'pass': True})
    untrusted = authenticated(ROLES[4], passwords[1], DB, 'SET ROLE ' + ROLES[3] + ';', 'u-cannot-become-p', allow=True)
    assert untrusted.returncode != 0 and 'permission denied to set role' in untrusted.stderr, 'U_ESCALATION_REJECTION'
    cases.append({'case': 'u-cannot-become-p', 'pass': True})
    item = authenticated(ROLES[4], passwords[1], DB, 'SET ROLE ' + ROLES[1] + '; SELECT id FROM public."ActivityBatchJobItem" LIMIT 0;', 'u-cannot-read-item', allow=True)
    assert item.returncode != 0 and 'permission denied' in item.stderr, 'U_ITEM_REJECTION'
    item = authenticated(ROLES[4], passwords[1], DB, 'SET ROLE ' + ROLES[1] + '; SELECT id FROM public."HumanCorrectionJobItem" LIMIT 0;', 'u-cannot-read-human-item', allow=True)
    assert item.returncode != 0 and 'permission denied' in item.stderr, 'U_ITEM_REJECTION'
    cases.append({'case': 'u-cannot-read-item-through-c', 'pass': True})
    save('AUTH-CASES.json', cases)
    auth_hash = hashlib.sha256(json.dumps(cases, sort_keys=True).encode()).hexdigest()
    urls = []
    for role, password in zip(ROLES[3:], passwords):
        urls.append('postgresql://' + role + ':' + password + '@127.0.0.1:5432/' + DB + '?connection_limit=1&options=' + quote('-c role=' + ROLES[1], safe=''))
    result = json.loads(probe({'mode': 'qualify', 'identity': identity, 'trustedUrl': urls[0], 'untrustedUrl': urls[1],
                              'installationSha256': install_hash, 'authenticationSha256': auth_hash}, 'actual-production-qualification').stdout)
    assert result['status'] == 'PASS_REAL_AUTHENTICATED_COMPONENTS'
    receipt.update(status='PASS_REAL_AUTHENTICATION_AND_QUALIFICATION', cases=len(cases), qualification=result,
                   elapsedSeconds=time.monotonic() - started)
    save('AUTHENTICATION-RESULT.json', receipt)
    if args.regressions:
        auth_deadline = None
        manifest = json.loads((repo / 'test/r5-authenticated-ci-suites.json').read_text())
        d7 = 'activity-os-r4-d7-time-correction.e2e-spec.ts'
        expected_files = {d7,
                          'activity-os-r5-e4-contribution-settlement-correction.e2e-spec.ts',
                          'activity-os-r5-adv010-contribution-progress.e2e-spec.ts',
                          'activity-os-r5-native-admission.e2e-spec.ts'}
        assert len(manifest) == 4 and {r['file'] for r in manifest} == expected_files
        assert all(r['config'] == 'test/jest-r5-ci-authenticated.config.ts' for r in manifest)
        # Split only across isolated runners. Keep each file intact and the
        # original manifest order and evidence numbers inside each fixture.
        selected = expected_files
        if args.regression_shard:
            selected = {d7} if args.regression_shard == 'd7' else expected_files - {d7}
        owner_url = 'postgresql://postgres@localhost/' + DB + '?host=' + quote(socket, safe='') + '&connection_limit=1'
        private_input = json.dumps({'identity': identity, 'ownerUrl': owner_url,
                                    'trustedUrl': urls[0], 'untrustedUrl': urls[1],
                                    'installationSha256': install_hash, 'authenticationSha256': auth_hash})
        stages = []
        for index, suite in enumerate(manifest):
            if suite['file'] not in selected:
                continue
            now = datetime.now(timezone.utc)
            if (campaign_end - now).total_seconds() <= 35:
                raise RuntimeError('ORIGINAL_CAMPAIGN_RESERVE_STOP_NO_RESET')
            deadline = time.monotonic() + min(600, (campaign_end - now).total_seconds())
            stage = {'file': suite['file'], 'startedAt': now.isoformat(),
                     'deadline': (now + timedelta(seconds=min(600, (campaign_end - now).total_seconds()))).isoformat(),
                     'limitSeconds': 600, 'campaignDeadline': campaign_end.isoformat()}
            stages.append(stage)
            save('REGRESSION-STAGES.json', stages)
            receipt['businessCalls'] = 'REGRESSION_TEST_PROCESSES_STARTED_NOT_COUNTED'
            # pnpm's frozen executable shim supplies its private-hoist resolution
            # paths, as in the existing ordinary `pnpm exec jest` CI entrypoint.
            p = docker(['exec', '-i', '--env', 'SRVF_R5_CI_AUTHENTICATED=1',
                        app_cid,
                        './node_modules/.bin/jest', '--config', suite['config'],
                        '--runInBand', '--runTestsByPath', 'test/e2e/' + suite['file']],
                       'regression-' + str(index + 1), text=private_input, timeout=575, allow=True)
            stage.update(exitCode=p.returncode, endedAt=stamp())
            save('REGRESSION-STAGES.json', stages)
            if p.returncode:
                print(json.dumps({'stage': 'JEST_REGRESSION_FAILED', 'file': suite['file'],
                                  'exitCode': p.returncode,
                                  'diagnosticTail': regression_failure_tail(p.stderr, p.stdout)}), flush=True)
                raise RuntimeError('REGRESSION_FAILED_' + suite['file'])
        assert {stage['file'] for stage in stages} == selected
        if args.regression_shard:
            receipt.update(status='PASS_REAL_AUTHENTICATION_AND_REGRESSION_SHARD', shard=args.regression_shard)
        else:
            receipt['status'] = 'PASS_REAL_AUTHENTICATION_AND_ALL_FOUR_REGRESSION_FILES'
except BaseException as error:
    receipt.update(status='FAIL', error={'type': type(error).__name__, 'safeReason': clean(str(error))},
                   elapsedSeconds=time.monotonic() - started)
finally:
    review_failed = False
    review_failure = None
    cleanup: dict[str, object] = {'status': 'NOT_CREATED', 'phase': 'RESOLVE_CREATE'}
    try:
        # Resolve a timed-out Docker create before deciding that nothing ran.
        if not cid:
            found = docker(['ps', '-aq', '--filter', 'name=^/' + name + '$', '--filter', 'label=' + label],
                           'resolve-pg-create-outcome', cleanup=True).stdout.strip()
            if found:
                assert re.fullmatch('[a-f0-9]{64}', found)
                assert json.loads(docker(['inspect', '--format', '{{json .Image}}', found], 'resolve-pg-image', cleanup=True).stdout) == pg_image_id
                cid = found
        if not app_cid:
            found = docker(['ps', '-aq', '--filter', 'name=^/' + name + '-app$', '--filter', 'label=' + label],
                           'resolve-node-create-outcome', cleanup=True).stdout.strip()
            if found:
                assert re.fullmatch('[a-f0-9]{64}', found)
                app_cid = found
        if app_cid:
            cleanup['phase'] = 'STOP_NODE'
            docker(['stop', '--time', '10', app_cid], 'node-stop', cleanup=True, timeout=15)
            docker(['rm', app_cid], 'node-remove', cleanup=True)
        if cid:
            cleanup['phase'] = 'SEAL_ROLES'
            cleanup['serverAtSeal'] = pg_exit_evidence(cid, 'pg-state-before-seal')
            sql('BEGIN;\n' + '\n'.join('ALTER ROLE ' + r + ' NOLOGIN PASSWORD NULL;' for r in ROLES[3:]) + '\nCOMMIT;', 'seal', cleanup=True)
            cleanup['phase'] = 'INDEPENDENT_CLOSEOUT'
            state = query("SELECT jsonb_build_object('rolesSealed',(SELECT bool_and(NOT rolcanlogin AND rolpassword IS NULL) FROM pg_authid WHERE rolname LIKE 'r5_%'),'otherClients',(SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid()),'prepared',(SELECT count(*) FROM pg_prepared_xacts));", 'independent-closeout', cleanup=True)
            cleanup['observedState'] = state
            assert state['rolesSealed'] and state['otherClients'] == state['prepared'] == 0
            if review_binding is not None:
                # A failed independent check must not prevent destroying this
                # disposable cluster or allow disposal to hide a failed check.
                try:
                    verify_review_install(*review_binding, cleanup=True)
                    state['reviewVerified'] = True
                except Exception as error:
                    review_failed = True
                    review_failure = {'type': type(error).__name__, 'safeReason': clean(str(error))}
                    state['reviewVerified'] = False
            cleanup['phase'] = 'STOP_PG'
            docker(['exec', '--user', 'postgres', cid, 'pg_ctl', '-D', '/var/lib/postgresql/data', '-m', 'fast', '-w', '-t', '10', 'stop'], 'pg-normal-stop', cleanup=True, timeout=15, allow=True)
            exited = docker(['wait', cid], 'pg-wait', cleanup=True, timeout=10)
            assert exited.stdout.strip() == '0', 'PG_ABNORMAL_EXIT_' + exited.stdout.strip()
            cleanup['phase'] = 'REMOVE_PG'
            docker(['rm', cid], 'pg-remove', cleanup=True)
            left = docker(['ps', '-aq', '--filter', 'label=' + label], 'no-containers', cleanup=True).stdout.strip()
            assert not left
            cleanup = {'status': 'PASS', 'sealed': state, 'matchingContainers': 0, 'persistentVolumes': 0}
        if socket_volume:
            cleanup['phase'] = 'REMOVE_SOCKET_VOLUME'
            docker(['volume', 'rm', socket_volume], 'socket-tmpfs-remove', cleanup=True)
            left = docker(['volume', 'ls', '--quiet', '--filter', 'label=' + label], 'no-socket-volumes', cleanup=True).stdout.strip()
            assert not left
            cleanup['ephemeralSocketVolumesRemaining'] = 0
        if review_failed:
            cleanup.update(status='FAIL_REVIEW_CLOSEOUT', resourceDisposal='CONFIRMED')
    except BaseException as error:
        cleanup.update(status='UNKNOWN_REQUIRES_INSPECTION_NO_REPLAY', type=type(error).__name__, safeReason=clean(str(error)))
        if cid:
            final_state = pg_exit_evidence(cid, 'pg-state-after-cleanup-error')
            cleanup['serverAfterCleanupError'] = final_state
            if final_state.get('status') == 'KNOWN' and final_state['running'] is False:
                try:
                    # Only this already stopped disposable cluster. Preserve
                    # UNKNOWN for SQL sealing even after resource disposal.
                    docker(['rm', cid], 'pg-remove-after-observed-exit', cleanup=True, timeout=5)
                    if socket_volume:
                        docker(['volume', 'rm', socket_volume], 'socket-remove-after-observed-exit', cleanup=True, timeout=5)
                    left = docker(['ps', '-aq', '--filter', 'label=' + label], 'containers-after-observed-exit', cleanup=True, timeout=5).stdout.strip()
                    volumes = docker(['volume', 'ls', '--quiet', '--filter', 'label=' + label], 'volumes-after-observed-exit', cleanup=True, timeout=5).stdout.strip()
                    cleanup['resourceDisposal'] = 'CONFIRMED' if not left and not volumes else 'UNKNOWN'
                except Exception:
                    cleanup['resourceDisposal'] = 'UNKNOWN'
    if cleanup['status'] != 'PASS':
        receipt['status'] = 'FAIL'
        if not receipt.get('error'):
            if review_failure is not None:
                receipt['error'] = review_failure
            elif cleanup.get('safeReason'):
                receipt['error'] = {'type': str(cleanup.get('type', 'RuntimeError')),
                                    'safeReason': clean(str(cleanup['safeReason']))}
            else:
                receipt['error'] = {'type': 'RuntimeError',
                                    'safeReason': str(cleanup['status'])}
    save('CLEANUP.json', cleanup)
    receipt['cleanup'] = cleanup
    save('RESULT.json', receipt)
    print(json.dumps({'status': receipt['status'], 'error': receipt.get('error'),
                      'cleanup': cleanup['status'], 'cleanupDetails': cleanup,
                      'elapsedSeconds': time.monotonic() - started}), flush=True)
raise SystemExit(0 if receipt['status'].startswith('PASS') and receipt['cleanup']['status'] == 'PASS' else 1)
