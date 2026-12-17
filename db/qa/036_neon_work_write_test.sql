-- Local disposable identity and session fixture; no real managed rows.
do $$begin
  if current_database()<>'brief_qa' or current_user<>'brief_h01'
     or exists(select from auth.users) or exists(select from neon_auth."user")
     or exists(select from neon_auth."session") then
    raise exception 'disposable session fixture required';
  end if;
end$$;
\ir ../neon/036_work_write.sql
begin;
do $test$
declare
  u uuid:=gen_random_uuid(); teacher uuid:=gen_random_uuid();
  s uuid:=gen_random_uuid(); ts uuid:=gen_random_uuid();
  o uuid:=gen_random_uuid(); other_o uuid:=gen_random_uuid();
  e uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
  t timestamptz:=statement_timestamp()+interval '1 day';
  sentinel uuid:=gen_random_uuid(); data jsonb; result jsonb;
begin
  insert into neon_auth."user" values
    (u,'student@example.invalid',true),(teacher,'teacher@example.invalid',true);
  insert into neon_auth."session" values(s,u,t),(ts,teacher,t);
  if not brief.neon_project_identity(u) then raise exception 'student projection failed'; end if;
  if not brief.neon_project_identity(teacher) then raise exception 'teacher projection failed'; end if;
  insert into brief.organizations(id,name) values(o,'QA organization'),(other_o,'QA foreign organization');
  insert into brief.members(org_id,user_id,role,state,display_name) values
    (o,u,'student','active','QA student'),(o,teacher,'moderator','active','QA teacher');
  perform set_config('request.jwt.claim.sub',sentinel::text,true);
  data:=jsonb_build_object('e',e,'k','consultation','n','QA consultation','descr','QA description',
    'place','QA room','starts',t,'ends',t+interval '1 hour','places',3);
  begin
    perform brief.neon_work_write(u,s,o,'create-event',data);
    raise exception 'student publication accepted';
  exception when insufficient_privilege then null; end;
  if auth.uid() is distinct from sentinel then raise exception 'context leaked on denial'; end if;
  if brief.neon_work_write(teacher,ts,o,'create-event',data) is distinct from to_jsonb(e) then
    raise exception 'publication result';
  end if;
  perform brief.neon_work_write(teacher,ts,o,'create-event',data);
  perform brief.neon_work_write(u,s,o,'signup-event',jsonb_build_object('e',e,'expected',1));
  perform brief.neon_work_write(u,s,o,'signup-event',jsonb_build_object('e',e,'expected',1));
  if (select count(*) from brief.events where org_id=o and id=e)<>1
     or (select count(*) from brief.event_signups where org_id=o and event_id=e and user_id=u)<>1 then
    raise exception 'publication or signup replay';
  end if;
  perform brief.neon_work_write(u,s,o,'withdraw-event',jsonb_build_object('e',e,'expected',1));
  result:=brief.neon_work_write(teacher,ts,o,'change-event',
    data||jsonb_build_object('expected',1,'n','Updated consultation'));
  if result->>'version' is distinct from '2' then raise exception 'change failed'; end if;
  begin
    perform brief.neon_work_write(u,s,o,'signup-event',jsonb_build_object('e',e,'expected',1));
    raise exception 'stale version accepted';
  exception when serialization_failure then null; end;
  data:=jsonb_build_object('a',a,'n','QA announcement','descr','QA body','recipients',jsonb_build_array(u));
  perform brief.neon_work_write(teacher,ts,o,'create-announcement',data);
  perform brief.neon_work_write(teacher,ts,o,'create-announcement',data);
  perform brief.neon_work_write(u,s,o,'acknowledge-announcement',jsonb_build_object('a',a));
  perform brief.neon_work_write(u,s,o,'acknowledge-announcement',jsonb_build_object('a',a));
  if (select count(*) from brief.announcements where org_id=o and id=a)<>1
     or (select count(*) from brief.announcement_reads where org_id=o and announcement_id=a and user_id=u)<>1 then
    raise exception 'announcement or receipt replay';
  end if;
  result:=brief.neon_work_write(teacher,ts,o,'cancel-event',jsonb_build_object('e',e,'expected',2));
  if result->>'version' is distinct from '3' then raise exception 'cancel failed'; end if;
  begin
    perform brief.neon_work_write(u,s,other_o,'acknowledge-announcement',jsonb_build_object('a',a));
    raise exception 'foreign organization accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform brief.neon_work_write(teacher,s,o,'cancel-event',jsonb_build_object('e',e,'expected',3));
    raise exception 'wrong subject accepted';
  exception when insufficient_privilege then null; end;
  execute 'set local role authenticated';
  begin
    perform brief.neon_work_write(u,s,o,'acknowledge-announcement',jsonb_build_object('a',a));
    raise exception 'client granted private write';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
  delete from neon_auth."session" where id=s;
  begin
    perform brief.neon_work_write(u,s,o,'acknowledge-announcement',jsonb_build_object('a',a));
    raise exception 'revoked session accepted';
  exception when insufficient_privilege then null; end;
  if auth.uid() is distinct from sentinel then raise exception 'context leaked'; end if;
end $test$;
rollback;
do $$begin
  if exists(select from auth.users) or exists(select from neon_auth."user")
     or exists(select from neon_auth."session") or exists(select from brief.organizations)
     or has_function_privilege('authenticated','brief.neon_work_write(uuid,uuid,uuid,text,jsonb)','EXECUTE') then
    raise exception 'write fixture or privilege leak';
  end if;
end$$;
\echo PASS private Neon work mutations, versions, replay, audience and context isolation
