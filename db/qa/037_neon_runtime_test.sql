-- Disposable PG17 only. Test the narrow runtime capability without issuing a password.
begin;
do $$begin
  if current_database()<>'brief_qa' or current_user<>'brief_h01'
     or exists(select from auth.users) or exists(select from neon_auth."user")
     or exists(select from neon_auth."session") or exists(select from brief.organizations)
     or exists(select from pg_roles where rolname='brief_rust04a_runtime') then
    raise exception 'isolated runtime fixture required';
  end if;
end$$;
create role brief_rust04a_runtime nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
-- In this disposable cluster only, simulate the required database isolation.
revoke connect on database postgres,brief_qa from public;
grant connect on database brief_qa to brief_rust04a_runtime;
grant usage on schema brief to brief_rust04a_runtime;
grant execute on function brief.neon_work_read(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,integer) to brief_rust04a_runtime;
grant execute on function brief.neon_work_write(uuid,uuid,uuid,text,jsonb) to brief_rust04a_runtime;
grant execute on function brief.neon_work_extra(uuid,uuid,uuid,text,jsonb) to brief_rust04a_runtime;
grant execute on function brief.neon_timetable(uuid,uuid,uuid,text,jsonb) to brief_rust04a_runtime;

do $test$
declare
  u uuid:=gen_random_uuid(); teacher uuid:=gen_random_uuid();
  s uuid:=gen_random_uuid(); ts uuid:=gen_random_uuid();
  o uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
  t timestamptz:=statement_timestamp()+interval '1 day';
  result jsonb;
  runtime constant text:='brief_rust04a_runtime';
begin
  if exists(select from pg_roles where rolname=runtime and
    (rolcanlogin or rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls or rolinherit))
    or pg_has_role(runtime,'authenticated','MEMBER')
    or has_database_privilege(runtime,'postgres','CONNECT')
    or not has_database_privilege(runtime,current_database(),'CONNECT')
    or has_schema_privilege(runtime,'brief','CREATE')
    or has_schema_privilege(runtime,'auth','USAGE')
    or has_schema_privilege(runtime,'neon_auth','USAGE') then
    raise exception 'runtime role isolation failure';
  end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='brief' and has_function_privilege(runtime,p.oid,'EXECUTE'))<>4
     or has_function_privilege(runtime,'brief.neon_project_identity(uuid)','EXECUTE') then
    raise exception 'unexpected runtime function privilege';
  end if;
  if exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('brief','auth','neon_auth') and c.relkind in ('r','p','v')
      and has_table_privilege(runtime,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) then
    raise exception 'unexpected runtime table privilege';
  end if;
  insert into neon_auth."user" values
    (u,'student@example.invalid',true),(teacher,'teacher@example.invalid',true);
  insert into neon_auth."session" values(s,u,t),(ts,teacher,t);
  if not brief.neon_project_identity(u) then raise exception 'student projection failed'; end if;
  if not brief.neon_project_identity(teacher) then raise exception 'teacher projection failed'; end if;
  insert into brief.organizations(id,name) values(o,'QA organization');
  insert into brief.members(org_id,user_id,role,state,display_name) values
    (o,u,'student','active','QA student'),(o,teacher,'moderator','active','QA teacher');

  execute 'set local role brief_rust04a_runtime';
  perform brief.neon_work_write(teacher,ts,o,'create-event',jsonb_build_object(
    'e',e,'k','consultation','n','QA consultation','descr','QA description',
    'place','QA room','starts',t,'ends',t+interval '1 hour','places',3));
  result:=brief.neon_work_read(u,s,o,'events',t-interval '1 day',t+interval '2 days',null,20);
  if jsonb_array_length(result)<>1 or result->0->>'id' is distinct from e::text then
    raise exception 'runtime event read failed';
  end if;
  perform brief.neon_work_write(u,s,o,'signup-event',jsonb_build_object('e',e,'expected',1));
  perform brief.neon_work_write(teacher,ts,o,'create-announcement',jsonb_build_object(
    'a',a,'n','QA announcement','descr','QA body','recipients',jsonb_build_array(u)));
  perform brief.neon_work_write(u,s,o,'acknowledge-announcement',jsonb_build_object('a',a));
  result:=brief.neon_work_read(u,s,o,'announcements',null,null,null,20);
  if not exists(select from jsonb_array_elements(result) r where r->>'id'=a::text and r->>'acknowledged_at' is not null) then
    raise exception 'runtime receipt read failed';
  end if;
  result:=brief.neon_work_extra(u,s,o,'event-detail',jsonb_build_object('e',e));
  if jsonb_array_length(result)<>1 or result->0->>'id' is distinct from e::text then
    raise exception 'runtime detail read failed';
  end if;
  result:=brief.neon_timetable(teacher,ts,o,'authorize-source','{"g":"QA","w":"2026-12-14"}');
  if result is distinct from 'true'::jsonb then raise exception 'runtime timetable authorization failed'; end if;
  begin
    perform brief.neon_project_identity(u);
    raise exception 'direct identity projection accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from brief.events;
    raise exception 'direct event table read accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from neon_auth."session";
    raise exception 'direct managed session read accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform brief.neon_work_read(teacher,s,o,'announcements',null,null,null,20);
    raise exception 'mismatched session accepted';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
end $test$;
rollback;
do $$begin
  if exists(select from pg_roles where rolname='brief_rust04a_runtime')
    or exists(select from auth.users) or exists(select from neon_auth."user")
    or exists(select from neon_auth."session") or exists(select from brief.organizations) then
    raise exception 'runtime fixture leaked';
  end if;
end$$;
\echo PASS isolated runtime grants, no direct data access, session-bound read and write
