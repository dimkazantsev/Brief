-- Disposable PG17 fixture only. Do not execute against managed Neon tables.
\ir ../neon/040_calendar_browser_context.sql
begin;
do $test$
declare
  u uuid:=gen_random_uuid(); t uuid:=gen_random_uuid(); x uuid:=gen_random_uuid();
  s uuid:=gen_random_uuid(); ts uuid:=gen_random_uuid(); xs uuid:=gen_random_uuid();
  o uuid:=gen_random_uuid(); other_o uuid:=gen_random_uuid();
  expiry timestamptz:=statement_timestamp()+interval '1 day';
  previous uuid:=gen_random_uuid(); result jsonb;
begin
  if current_database()<>'brief_qa' or current_user<>'brief_h01'
     or exists(select from auth.users) or exists(select from neon_auth."user")
     or exists(select from neon_auth."session") or exists(select from brief.organizations) then
    raise exception 'disposable QA required';
  end if;
  insert into neon_auth."user" values
    (u,'student@example.invalid',true),(t,'teacher@example.invalid',true),(x,'external@example.invalid',true);
  insert into neon_auth."session" values(s,u,expiry),(ts,t,expiry),(xs,x,expiry);
  perform brief.neon_project_identity(u);
  perform brief.neon_project_identity(t);
  perform brief.neon_project_identity(x);
  insert into brief.organizations(id,name) values(o,'QA organization'),(other_o,'Other QA');
  insert into brief.members(org_id,user_id,role,state,display_name) values
    (o,u,'student','active','QA student'),(o,t,'moderator','active','QA moderator'),
    (o,x,'external','active','QA external');
  perform set_config('request.jwt.claim.sub',previous::text,true);
  result:=brief.neon_work_extra(u,s,o,'calendar-context','{}');
  if result->>'userId' is distinct from u::text or result->>'role' is distinct from 'student'
      or result->>'state' is distinct from 'active' then raise exception 'calendar context mismatch';end if;
  result:=brief.neon_work_extra(t,ts,o,'announcement-recipients','{"page_size":40}');
  if jsonb_array_length(result)<>2 or exists(select from jsonb_array_elements(result) r
      where r->>'user_id'=x::text or r?'email' or r?'phone' or r?'group_name' or r?'course')
    then raise exception 'recipient scope mismatch';end if;
  result:=brief.neon_work_extra(t,ts,o,'announcement-recipients','{"page_size":1}');
  if jsonb_array_length(result)<>1 then raise exception 'recipient limit mismatch';end if;
  result:=brief.neon_work_extra(t,ts,o,'announcement-recipients',jsonb_build_object('page_size',1,'after_id',result->0->>'user_id'));
  if jsonb_array_length(result)<>1 then raise exception 'recipient cursor mismatch';end if;
  begin perform brief.neon_work_extra(u,s,o,'announcement-recipients','{"page_size":40}');
    raise exception 'student directory accepted';exception when insufficient_privilege then null;end;
  begin perform brief.neon_work_extra(x,xs,o,'calendar-context','{}');
    raise exception 'external context accepted';exception when insufficient_privilege then null;end;
  begin perform brief.neon_work_extra(u,s,other_o,'calendar-context','{}');
    raise exception 'other org accepted';exception when insufficient_privilege then null;end;
  begin perform brief.neon_work_extra(u,ts,o,'calendar-context','{}');
    raise exception 'wrong session accepted';exception when insufficient_privilege then null;end;
  begin perform brief.neon_work_extra(t,ts,o,'announcement-recipients','{"page_size":41}');
    raise exception 'oversize accepted';exception when invalid_parameter_value then null;end;
  if auth.uid() is distinct from previous then raise exception 'identity leaked';end if;
end $test$;
rollback;
do $$begin
  if exists(select from auth.users) or exists(select from neon_auth."user")
     or exists(select from neon_auth."session") or exists(select from brief.organizations)
     or has_function_privilege('authenticated','brief.neon_work_extra(uuid,uuid,uuid,text,jsonb)','EXECUTE') then
    raise exception 'fixture or privilege leak';
  end if;
end$$;
\echo PASS private Neon calendar context and scoped minimal recipient directory
