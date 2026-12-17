-- Disposable PG17 fixture, not a live upstream fetch.
do $$begin
  if current_database()<>'brief_qa' or current_user<>'brief_h01'
     or exists(select from auth.users) or exists(select from neon_auth."user")
     or exists(select from neon_auth."session") or exists(select from brief.organizations) then
    raise exception 'disposable session fixture required';
  end if;
end$$;
\ir ../neon/039_timetable_source.sql
begin;
do $test$
declare
  u uuid:=gen_random_uuid(); teacher uuid:=gen_random_uuid();
  s uuid:=gen_random_uuid(); ts uuid:=gen_random_uuid();
  o uuid:=gen_random_uuid(); sentinel uuid:=gen_random_uuid();
  expires timestamptz:=statement_timestamp()+interval '1 day';
  w date:=date '2026-12-14';
  data jsonb; result jsonb; revision text;
begin
  insert into neon_auth."user" values
    (u,'student@example.invalid',true),(teacher,'teacher@example.invalid',true);
  insert into neon_auth."session" values(s,u,expires),(ts,teacher,expires);
  perform brief.neon_project_identity(u);
  perform brief.neon_project_identity(teacher);
  insert into brief.organizations(id,name) values(o,'QA organization');
  insert into brief.members(org_id,user_id,role,state,display_name) values
    (o,u,'student','active','QA student'),(o,teacher,'moderator','active','QA teacher');
  perform set_config('request.jwt.claim.sub',sentinel::text,true);
  data:=jsonb_build_object('g','QA','w',w,'entries',jsonb_build_array(
    jsonb_build_object('day',1,'start','09:00','end','10:00','title','QA lesson','location','QA room')));
  begin
    perform brief.neon_timetable(u,s,o,'review-timetable',data);
    raise exception 'student review accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform brief.neon_timetable(u,s,o,'authorize-source',data);
    raise exception 'student source authorization accepted';
  exception when insufficient_privilege then null; end;
  if brief.neon_timetable(teacher,ts,o,'authorize-source',data) is distinct from 'true'::jsonb then
    raise exception 'moderator source authorization failed';
  end if;
  result:=brief.neon_timetable(teacher,ts,o,'refresh-source',data||jsonb_build_object(
    's','https://www.asu.ru/timetable/students/7/1/?file=1.ics'));
  if result->>'status' is distinct from 'requires_review' then raise exception 'unreviewed refresh accepted'; end if;
  result:=brief.neon_timetable(teacher,ts,o,'review-timetable',data);
  revision:=result->>'revision';
  if revision is null or result->>'added' is distinct from '1' then raise exception 'review failed'; end if;
  result:=brief.neon_timetable(teacher,ts,o,'import-timetable',data||jsonb_build_object('expected',revision));
  if result->'provenance'->>'method' is distinct from 'reviewed' then raise exception 'reviewed import failed'; end if;
  begin
    perform brief.neon_timetable(teacher,ts,o,'import-timetable',data||jsonb_build_object('expected',revision));
    raise exception 'stale revision accepted';
  exception when serialization_failure then null; end;
  result:=brief.neon_timetable(teacher,ts,o,'timetable-provenance',data);
  if result->>'method' is distinct from 'reviewed' then raise exception 'provenance failed'; end if;
  if (select count(*) from brief.group_timetable where org_id=o and active)<>1 then
    raise exception 'timetable rows incorrect';
  end if;
  data:=data||jsonb_build_object('s','https://www.asu.ru/timetable/students/7/1/?file=1.ics');
  result:=brief.neon_timetable(teacher,ts,o,'refresh-source',data);
  if result->>'status' is distinct from 'unchanged' then raise exception 'unchanged refresh failed'; end if;
  data:=jsonb_set(data,'{entries}',data->'entries'||jsonb_build_array(
    jsonb_build_object('day',2,'start','10:00','end','11:00','title','QA lesson two','location','QA room')));
  result:=brief.neon_timetable(teacher,ts,o,'refresh-source',data);
  if result->>'status' is distinct from 'updated' or result->>'retired' is distinct from '0' then
    raise exception 'additive refresh failed';
  end if;
  result:=brief.neon_timetable(teacher,ts,o,'refresh-source',jsonb_set(data,'{entries}',jsonb_build_array(data->'entries'->0)));
  if result->>'status' is distinct from 'requires_review' or (select count(*) from brief.group_timetable where org_id=o and active)<>2 then
    raise exception 'destructive refresh accepted';
  end if;
  execute 'set local role authenticated';
  begin
    perform brief.neon_timetable(teacher,ts,o,'timetable-provenance',data);
    raise exception 'client dispatcher accepted';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
  delete from neon_auth."session" where id=ts;
  begin
    perform brief.neon_timetable(teacher,ts,o,'timetable-provenance',data);
    raise exception 'revoked session accepted';
  exception when insufficient_privilege then null; end;
  if auth.uid() is distinct from sentinel then raise exception 'context leaked'; end if;
end $test$;
rollback;
do $$begin
  if exists(select from auth.users) or exists(select from neon_auth."user")
    or exists(select from neon_auth."session") or exists(select from brief.organizations)
    or has_function_privilege('authenticated','brief.neon_timetable(uuid,uuid,uuid,text,jsonb)','EXECUTE') then
    raise exception 'timetable fixture or privilege leak';
  end if;
end$$;
\echo PASS private Neon source authorization, additive refresh, removal denial and provenance
