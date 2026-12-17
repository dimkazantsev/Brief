\set ON_ERROR_STOP on
-- Use ONLY with a new disposable PostgreSQL 17 cluster, never a shared service.
do $$
begin
  if current_database() <> 'brief_qa' or current_user <> 'brief_h01'
     or current_setting('server_version_num')::int / 10000 <> 17
     or to_regnamespace('auth') is not null or to_regnamespace('brief') is not null
     or to_regrole('authenticated') is not null
     or exists (select from pg_tables where schemaname = 'public') then
    raise exception 'An empty disposable brief_qa cluster on PostgreSQL 17 is required';
  end if;
  raise notice 'Clean database, PostgreSQL %', current_setting('server_version');
end $$;

\ir 000_test_auth.sql
\ir ../001_foundation.sql
\ir 001_rls_test.sql
\ir ../002_access_control.sql
\ir 004_access_test.sql
\ir ../003_registration_management.sql
\ir 005_registration_test.sql
\ir ../004_projects_tasks.sql
\ir 007_tasks_test.sql
\ir ../005_verified_access.sql
\ir 008_identity_test.sql
\ir ../006_task_audit_reason.sql
\ir ../007_task_history_candidates.sql
\ir ../008_project_details.sql
\ir ../009_task_filters.sql
\ir ../010_task_submissions.sql
\ir ../011_calendar_deadlines.sql
\ir ../012_calendar_events.sql
\ir ../013_event_signups.sql
\ir ../014_announcements.sql
\ir ../015_event_lifecycle.sql
\ir ../016_event_participants.sql
\ir ../017_announcement_recipients.sql
\ir ../018_event_templates.sql
\ir ../019_user_timezone.sql
\ir ../020_group_timetable.sql
\ir ../021_work_ui_context.sql
\ir ../022_work_create_replay.sql
\ir ../023_candidate_search.sql
\ir ../024_event_reminders.sql
\ir ../025_calendar_publication_replay.sql
\ir ../026_calendar_detail.sql
\ir ../027_calendar_export.sql
\ir ../028_versioned_event_signup.sql
\ir ../029_reviewed_timetable_revision.sql
\ir ../030_timetable_preview_diff.sql
\ir ../031_safe_timetable_refresh.sql
\ir ../032_event_delivery.sql
\ir ../033_timetable_provenance.sql

-- Check the final schema as well as the per-migration tests.
do $$
declare
  tbl record;
  dirty boolean;
  n integer := 0;
begin
  if exists (select from auth.users) then raise exception 'auth fixtures left behind'; end if;
  for tbl in select tablename, rowsecurity from pg_tables where schemaname = 'brief' loop
    n := n + 1;
    if not tbl.rowsecurity then raise exception 'RLS missing on %', tbl.tablename; end if;
    if has_table_privilege('authenticated', format('brief.%I',tbl.tablename),
                           'INSERT,UPDATE,DELETE,TRUNCATE') then
      raise exception 'Direct write privilege on %', tbl.tablename;
    end if;
    execute format('select exists (select from brief.%I)', tbl.tablename) into dirty;
    if dirty then raise exception 'Fixtures left in %', tbl.tablename; end if;
  end loop;
  if n <> 36 then raise exception 'Unexpected table count % after 033', n; end if;
  if exists (
    select from pg_proc p where p.pronamespace = 'brief'::regnamespace and p.prosecdef
    and (('search_path=""' = any(p.proconfig)) is distinct from true
         or exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))
                    where grantee = 0 and privilege_type = 'EXECUTE'))
  ) then raise exception 'Unexpected search_path or PUBLIC execute on security definer'; end if;
  raise notice 'RLS on % tables, no direct writes, no fixtures left', n;
end $$;

-- Exercise the optional synthetic dataset against the latest schema. No load claims.
BEGIN;
\set brief_in_transaction 1
\ir 002_performance_fixture.sql
do $$
begin
  if (select count(*) from brief.tasks) <> 10000
    or (select count(*) from brief.messages) <> 20000
    or (select count(*) from brief.members) <> 100 then
    raise exception 'Unexpected performance fixture size';
  end if;
end $$;
\ir 003_performance_read.sql
ROLLBACK;
\unset brief_in_transaction
do $$
begin
  if exists (select from auth.users) or exists (select from brief.organizations) then
    raise exception 'Performance fixtures left behind';
  end if;
end $$;
\echo BRIEF PostgreSQL 17 QA passed

\ir 034_neon_identity_test.sql

\ir 035_neon_work_read_test.sql

\ir 036_neon_work_write_test.sql

\ir 038_neon_extra_test.sql

\ir 039_neon_timetable_test.sql

\ir 040_neon_source_test.sql

\ir 037_neon_runtime_test.sql

\ir 041_neon_calendar_browser_test.sql
