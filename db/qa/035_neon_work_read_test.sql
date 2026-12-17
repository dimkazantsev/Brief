-- Local disposable Neon-shaped session fixture, not a live authentication test.
do $$begin
  if current_database()<>'brief_qa' or current_user<>'brief_h01'
     or to_regclass('neon_auth."session"') is not null
     or exists(select from auth.users) or exists(select from neon_auth."user") then
    raise exception 'disposable session fixture required';
  end if;
end$$;
create table neon_auth."session"(
  id uuid primary key,"userId" uuid not null references neon_auth."user",
  "expiresAt" timestamptz not null
);
\ir ../neon/035_work_read.sql
begin;
do $test$
declare
  u uuid:=gen_random_uuid(); teacher uuid:=gen_random_uuid();
  s uuid:=gen_random_uuid(); expired uuid:=gen_random_uuid();
  o uuid:=gen_random_uuid(); foreign_org uuid:=gen_random_uuid();
  e uuid:=gen_random_uuid(); t timestamptz:=statement_timestamp()+interval '1 day';
  a jsonb; sentinel uuid:=gen_random_uuid();
begin
  insert into neon_auth."user" values
    (u,'student@example.invalid',true),(teacher,'teacher@example.invalid',true);
  insert into neon_auth."session" values
    (s,u,t),(expired,u,statement_timestamp()-interval '1 second');
  if not brief.neon_project_identity(u) or not brief.neon_project_identity(teacher) then
    raise exception 'fixture identity projection failed';
  end if;
  insert into brief.organizations(id,name) values(o,'QA organization'),(foreign_org,'QA foreign organization');
  insert into brief.members(org_id,user_id,role,state,display_name) values
    (o,u,'student','active','QA student'),(o,teacher,'moderator','active','QA teacher');
  perform set_config('request.jwt.claim.sub',teacher::text,true);
  perform brief.publish_calendar_event_v3(o,e,'consultation','QA consultation','','QA room',t,t+interval '1 hour',3);
  perform set_config('request.jwt.claim.sub',sentinel::text,true);
  a:=brief.neon_work_read(u,s,o,'events',t-interval '1 day',t+interval '2 days',null,20);
  if jsonb_array_length(a)<>1 or a->0->>'id'<>e::text then
    raise exception 'consultation list failed';
  end if;
  if auth.uid() is distinct from sentinel then raise exception 'identity context leaked'; end if;
  a:=brief.neon_work_read(u,s,o,'announcements',null,null,null,20);
  if jsonb_array_length(a)<>1 then raise exception 'announcement list failed'; end if;
  if brief.neon_work_read(u,s,o,'calendar',t,t+interval '1 day',null,20)<>'[]'::jsonb
     or brief.neon_work_read(u,s,o,'timetable',t,t+interval '1 day',null,20)<>'[]'::jsonb then
    raise exception 'unexpected task or timetable rows';
  end if;
  begin
    perform brief.neon_work_read(teacher,s,o,'announcements',null,null,null,20);
    raise exception 'wrong subject accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform brief.neon_work_read(u,expired,o,'announcements',null,null,null,20);
    raise exception 'expired session accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform brief.neon_work_read(u,s,foreign_org,'announcements',null,null,null,20);
    raise exception 'foreign organization accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform brief.neon_work_read(u,s,o,'unknown',null,null,null,20);
    raise exception 'unknown route accepted';
  exception when invalid_parameter_value then null; end;
  execute 'set local role authenticated';
  begin
    perform brief.neon_work_read(u,s,o,'announcements',null,null,null,20);
    raise exception 'client granted private dispatcher';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
  delete from neon_auth."session" where id=s;
  begin
    perform brief.neon_work_read(u,s,o,'announcements',null,null,null,20);
    raise exception 'revoked session accepted';
  exception when insufficient_privilege then null; end;
  if auth.uid() is distinct from sentinel then raise exception 'identity context leaked on denial'; end if;
end $test$;
rollback;
do $$begin
  if exists(select from auth.users) or exists(select from neon_auth."user")
     or exists(select from neon_auth."session") or exists(select from brief.organizations)
     or has_function_privilege('authenticated','brief.neon_work_read(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,integer)','EXECUTE') then
    raise exception 'read fixture or privilege leak';
  end if;
end$$;
\echo PASS private Neon work read fixture, session expiry, revocation, audience and context isolation
