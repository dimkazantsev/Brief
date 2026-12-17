-- Disposable PG17 fixture, not a live Neon session.
do $$begin
  if current_database()<>'brief_qa' or current_user<>'brief_h01'
     or exists(select from auth.users) or exists(select from neon_auth."user")
     or exists(select from neon_auth."session") or exists(select from brief.organizations) then
    raise exception 'disposable session fixture required';
  end if;
end$$;
\ir ../neon/037_work_extra.sql
begin;
do $test$
declare
  u uuid:=gen_random_uuid(); teacher uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid();
  s uuid:=gen_random_uuid(); ts uuid:=gen_random_uuid(); ss uuid:=gen_random_uuid();
  o uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
  template uuid:=gen_random_uuid(); sentinel uuid:=gen_random_uuid();
  t timestamptz:=statement_timestamp()+interval '30 minutes';
  expiry timestamptz:=statement_timestamp()+interval '1 day';
  result jsonb; data jsonb;
begin
  insert into neon_auth."user" values
    (u,'student@example.invalid',true),(teacher,'teacher@example.invalid',true),(stranger,'other@example.invalid',true);
  insert into neon_auth."session" values(s,u,expiry),(ts,teacher,expiry),(ss,stranger,expiry);
  perform brief.neon_project_identity(u);
  perform brief.neon_project_identity(teacher);
  perform brief.neon_project_identity(stranger);
  insert into brief.organizations(id,name) values(o,'QA organization');
  insert into brief.members(org_id,user_id,role,state,display_name) values
    (o,u,'student','active','QA student'),(o,teacher,'moderator','active','QA teacher'),
    (o,stranger,'student','active','QA other');
  perform set_config('request.jwt.claim.sub',sentinel::text,true);
  perform brief.neon_work_write(teacher,ts,o,'create-event',jsonb_build_object(
    'e',e,'k','consultation','n','QA consultation','descr','QA description',
    'place','QA room','starts',t,'ends',t+interval '1 hour','places',3));
  perform brief.neon_work_write(u,s,o,'signup-event',jsonb_build_object('e',e,'expected',1));
  result:=brief.neon_work_extra(u,s,o,'event-detail',jsonb_build_object('e',e));
  if jsonb_array_length(result)<>1 or result->0->>'id' is distinct from e::text
    or result->0->>'registered' is distinct from 'true' then raise exception 'event detail failed'; end if;
  result:=brief.neon_work_extra(teacher,ts,o,'event-participants',jsonb_build_object('e',e,'page_size',20));
  if jsonb_array_length(result)<>1 or result->0->>'user_id' is distinct from u::text then
    raise exception 'participants failed';
  end if;
  begin
    perform brief.neon_work_extra(u,s,o,'event-participants',jsonb_build_object('e',e,'page_size',20));
    raise exception 'student participants accepted';
  exception when insufficient_privilege then null; end;
  perform brief.neon_work_write(teacher,ts,o,'create-announcement',jsonb_build_object(
    'a',a,'n','QA targeted','descr','QA body','recipients',jsonb_build_array(u)));
  result:=brief.neon_work_extra(u,s,o,'announcement-detail',jsonb_build_object('a_id',a));
  if jsonb_array_length(result)<>1 or result->0->>'id' is distinct from a::text then
    raise exception 'announcement detail failed';
  end if;
  if brief.neon_work_extra(stranger,ss,o,'announcement-detail',jsonb_build_object('a_id',a))<>'[]'::jsonb then
    raise exception 'targeted announcement leaked';
  end if;
  data:=jsonb_build_object('t',template,'k','consultation','n','QA template','descr','QA description',
    'place','QA room','places',3,'minutes',60);
  perform brief.neon_work_extra(teacher,ts,o,'save-event-template',data);
  perform brief.neon_work_extra(teacher,ts,o,'save-event-template',data);
  result:=brief.neon_work_extra(teacher,ts,o,'event-templates','{"page_size":20}');
  if jsonb_array_length(result)<>1 or result->0->>'id' is distinct from template::text then
    raise exception 'template replay failed';
  end if;
  perform brief.neon_work_extra(teacher,ts,o,'archive-event-template',jsonb_build_object('t',template));
  if brief.neon_work_extra(teacher,ts,o,'event-templates','{"page_size":20}')<>'[]'::jsonb then
    raise exception 'template archive failed';
  end if;
  perform brief.neon_work_extra(u,s,o,'set-reminder-preference','{"minutes":60}');
  result:=brief.neon_work_extra(u,s,o,'event-reminders','{"page_size":20}');
  if jsonb_array_length(result->'items')<>1 or result->'items'->0->>'id' is distinct from e::text then
    raise exception 'due reminder missing';
  end if;
  result:=brief.neon_work_extra(u,s,o,'export-event',jsonb_build_object('e',e));
  if result->>'id' is distinct from e::text or result->>'minutes' is distinct from '60' then
    raise exception 'export failed';
  end if;
  perform brief.neon_work_extra(u,s,o,'acknowledge-reminder',jsonb_build_object('e',e,'expected',1));
  perform brief.neon_work_extra(u,s,o,'acknowledge-reminder',jsonb_build_object('e',e,'expected',1));
  result:=brief.neon_work_extra(u,s,o,'event-reminders','{"page_size":20}');
  if jsonb_array_length(result->'items')<>0 then raise exception 'reminder replay failed'; end if;
  perform brief.neon_work_extra(u,s,o,'set-timezone','{"z":"Asia/Barnaul"}');
  result:=brief.neon_work_extra(u,s,o,'get-timezone','{}');
  if result->>'zone' is distinct from 'Asia/Barnaul' then raise exception 'timezone failed'; end if;
  result:=brief.neon_work_extra(stranger,ss,o,'get-timezone','{}');
  if result->>'zone' is not null then raise exception 'timezone leaked'; end if;
  begin
    perform brief.neon_work_extra(u,s,o,'event-reminders','{"page_size":21}');
    raise exception 'page bound accepted';
  exception when invalid_parameter_value then null; end;
  execute 'set local role authenticated';
  begin
    perform brief.neon_work_extra(u,s,o,'get-timezone','{}');
    raise exception 'client granted private extra route';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
  delete from neon_auth."session" where id=s;
  begin
    perform brief.neon_work_extra(u,s,o,'get-timezone','{}');
    raise exception 'revoked session accepted';
  exception when insufficient_privilege then null; end;
  if auth.uid() is distinct from sentinel then raise exception 'context leaked'; end if;
end $test$;
rollback;
do $$begin
  if exists(select from auth.users) or exists(select from neon_auth."user")
    or exists(select from neon_auth."session") or exists(select from brief.organizations)
    or has_function_privilege('authenticated','brief.neon_work_extra(uuid,uuid,uuid,text,jsonb)','EXECUTE') then
    raise exception 'extra fixture or privilege leak';
  end if;
end$$;
\echo PASS private Neon calendar details, templates, reminders, export and timezone
