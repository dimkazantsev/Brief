-- Read-only preflight on the dedicated Neon QA database.
-- Never use a login credential on a branch that cannot isolate it from other databases.
select current_database() as database_name,
  current_database()='brief_rust04a_qa' as expected_database,
  exists(select from pg_roles where rolname='brief_rust04a_runtime') as runtime_exists,
  to_regprocedure('brief.neon_work_read(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,integer)') is not null as read_ready,
  to_regprocedure('brief.neon_work_write(uuid,uuid,uuid,text,jsonb)') is not null as write_ready;
select datname, exists(select from aclexplode(coalesce(datacl,acldefault('d',datdba))) a
  where a.grantee=0 and a.privilege_type='CONNECT') as public_connect
from pg_database where datallowconn and not datistemplate order by datname;
-- A new role inherits PUBLIC privileges. REVOKE from just that role is not a deny.
-- Do not create the runtime login if any unrelated database permits PUBLIC CONNECT.
