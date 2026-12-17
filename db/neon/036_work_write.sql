-- Private session-bound mutations for RUST 04A; no runtime grants yet.
-- Trusted server must validate the opaque session with Managed Better Auth first.
begin;
do $guard$
begin
  if current_database() not in ('brief_rust04a_qa','brief_qa')
     or to_regprocedure('brief.neon_work_read(uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,integer)') is null then
    raise exception 'Neon read boundary required';
  end if;
end $guard$;

create function brief.neon_work_write(u uuid,s uuid,o uuid,route text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  result jsonb;
  recipients uuid[];
  previous_subject text:=current_setting('request.jwt.claim.sub',true);
begin
  if route is null or route not in ('create-event','change-event','cancel-event',
    'signup-event','withdraw-event','create-announcement','acknowledge-announcement')
     or payload is null or jsonb_typeof(payload)<>'object'
     or octet_length(payload::text)>16384 then
    raise exception 'invalid write request' using errcode='22023';
  end if;
  if u is null or s is null or o is null or not exists (
    select 1 from neon_auth."session" ns
    join neon_auth."user" m on m.id=ns."userId"
    where ns.id=s and ns."userId"=u and ns."expiresAt">statement_timestamp()
      and m."emailVerified" is true
  ) then
    raise exception 'session required' using errcode='42501';
  end if;
  if not brief.neon_project_identity(u) then
    raise exception 'identity required' using errcode='42501';
  end if;
  perform set_config('request.jwt.claim.sub',u::text,true);
  if not exists(select 1 from brief.organizations v where v.id=o)
     or not brief.is_internal(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  -- Existing RPCs own permission, optimistic version and replay checks.
  -- No dynamic SQL or direct writes to work tables.
  case route
    when 'create-event' then
      result:=to_jsonb(brief.publish_calendar_event_v3(o,(payload->>'e')::uuid,
        payload->>'k',payload->>'n',payload->>'descr',payload->>'place',
        (payload->>'starts')::timestamptz,(payload->>'ends')::timestamptz,
        (payload->>'places')::integer));
    when 'change-event' then
      result:=brief.change_calendar_event(o,(payload->>'e')::uuid,(payload->>'expected')::bigint,
        payload->>'n',payload->>'descr',payload->>'place',
        (payload->>'starts')::timestamptz,(payload->>'ends')::timestamptz,
        (payload->>'places')::integer);
    when 'cancel-event' then
      result:=brief.cancel_calendar_event(o,(payload->>'e')::uuid,(payload->>'expected')::bigint);
    when 'signup-event','withdraw-event' then
      result:=brief.event_signup_versioned(o,(payload->>'e')::uuid,
        (payload->>'expected')::bigint,route='withdraw-event');
    when 'create-announcement' then
      if payload->'recipients' is not null and payload->'recipients'<>'null'::jsonb then
        if jsonb_typeof(payload->'recipients')<>'array' then
          raise exception 'invalid recipients' using errcode='22023';
        end if;
        if jsonb_array_length(payload->'recipients') not between 1 and 30 then
          raise exception 'invalid recipients' using errcode='22023';
        end if;
        select array_agg(v::uuid) into recipients
          from jsonb_array_elements_text(payload->'recipients') v;
      end if;
      result:=to_jsonb(brief.publish_announcement_v3(o,(payload->>'a')::uuid,
        payload->>'n',payload->>'descr',recipients));
    when 'acknowledge-announcement' then
      result:=brief.acknowledge_announcement(o,(payload->>'a')::uuid);
  end case;
  perform set_config('request.jwt.claim.sub',coalesce(previous_subject,''),true);
  return result;
end $fn$;
revoke all on function brief.neon_work_write(uuid,uuid,uuid,text,jsonb) from public,authenticated;
commit;
