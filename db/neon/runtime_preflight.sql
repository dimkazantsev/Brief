-- Read-only preflight on the dedicated Neon QA database.
-- The reserved postgres/template1 databases are owned by cloud_admin and Neon
-- does not allow customers to revoke their PUBLIC CONNECT. Never put unrelated
-- application data on the same project/branch as the private runtime.
select current_database() as database_name,
  current_database()='brief_rust04a_qa' as expected_database,
  exists(select from pg_roles where rolname='brief_rust04a_runtime') as runtime_exists,
  to_regprocedure('brief.neon_work_read(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,integer)') is not null as read_ready,
  to_regprocedure('brief.neon_work_write(uuid,uuid,uuid,text,jsonb)') is not null as write_ready,
  not exists(select from pg_database
    where datallowconn and datname<>current_database()
      and not (datname in ('postgres','template1') and pg_get_userbyid(datdba)='cloud_admin')) as no_other_application_databases;
select datname,pg_get_userbyid(datdba) as database_owner,
  exists(select from aclexplode(coalesce(datacl,acldefault('d',datdba))) a
  where a.grantee=0 and a.privilege_type='CONNECT') as public_connect
from pg_database where datallowconn order by datname;
-- Reject any other application database, even if its PUBLIC CONNECT is closed.
-- Reserved system catalogs are not application data; do not change their ACLs.
