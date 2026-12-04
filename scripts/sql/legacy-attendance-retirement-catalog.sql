-- Run on the disposable pre-migration and post-migration PG databases.
-- Outputs catalog metadata only; never queries attendance rows or changes privileges.
\set ON_ERROR_STOP on
BEGIN READ ONLY;

SELECT
  c.oid::regclass AS relation,
  c.relkind AS kind,
  c.relacl AS acl
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('AttendanceSheet', 'AttendanceRecord', 'activity_check_ins')
ORDER BY c.relname;

SELECT
  con.conrelid::regclass AS source_relation,
  con.conname AS fk,
  con.confrelid::regclass AS target_relation,
  pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
WHERE con.contype = 'f'
  AND (
    con.conrelid IN (
      to_regclass('public."AttendanceSheet"'),
      to_regclass('public."AttendanceRecord"'),
      to_regclass('public.activity_check_ins')
    )
    OR con.confrelid IN (
      to_regclass('public."AttendanceSheet"'),
      to_regclass('public."AttendanceRecord"'),
      to_regclass('public.activity_check_ins')
    )
  )
ORDER BY source_relation, fk;

SELECT DISTINCT
  rw.ev_class::regclass AS dependent_relation,
  dep.refobjid::regclass AS referenced_relation
FROM pg_depend dep
JOIN pg_rewrite rw ON rw.oid = dep.objid AND dep.classid = 'pg_rewrite'::regclass
WHERE dep.refclassid = 'pg_class'::regclass
  AND dep.refobjid IN (
    to_regclass('public."AttendanceSheet"'),
    to_regclass('public."AttendanceRecord"'),
    to_regclass('public.activity_check_ins')
  )
ORDER BY dependent_relation, referenced_relation;

-- Stored SQL and PL/pgSQL bodies can refer to relations without a pg_depend edge.
SELECT
  p.oid::regprocedure AS routine,
  p.proacl AS acl,
  p.prosecdef AS security_definer,
  t.tgrelid::regclass AS trigger_relation,
  t.tgname AS trigger_name
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
LEFT JOIN pg_trigger t ON t.tgfoid = p.oid AND NOT t.tgisinternal
WHERE n.nspname = 'public'
  AND (p.prosrc ~* 'AttendanceSheet|AttendanceRecord|activity_check_ins'
    OR t.tgrelid IN (
      to_regclass('public."AttendanceSheet"'),
      to_regclass('public."AttendanceRecord"'),
      to_regclass('public.activity_check_ins')
    ))
ORDER BY routine, trigger_relation, trigger_name;

ROLLBACK;
