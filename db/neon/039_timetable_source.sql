-- Trusted Rust source fetch and additive refresh. No client-controlled provider mode.
begin;
do $guard$
begin
  if current_database() not in ('brief_rust04a_qa','brief_qa')
     or to_regprocedure('brief.neon_timetable(uuid,uuid,uuid,text,jsonb)') is null then
    raise exception 'Neon extra boundary required';
  end if;
end $guard$;
create or replace function brief.neon_timetable(u uuid,s uuid,o uuid,route text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  result jsonb;
  previous_subject text:=current_setting('request.jwt.claim.sub',true);
  g text;
  w date;
begin
  if route is null or route not in ('import-timetable','review-timetable','timetable-provenance',
    'authorize-source','refresh-source')
     or payload is null or jsonb_typeof(payload)<>'object'
     or octet_length(payload::text)>65536 then
    raise exception 'invalid timetable request' using errcode='22023';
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
     or not brief.can_moderate(o) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  g:=payload->>'g';
  w:=(payload->>'w')::date;
  case route
    when 'authorize-source' then
      perform brief.timetable_revision(o,g,w);
      result:='true'::jsonb;
    when 'review-timetable' then
      result:=brief.timetable_preview_diff(o,g,w,payload->'entries')
        ||jsonb_build_object('lastProvenance',brief.timetable_last_provenance(o,g,w));
    when 'refresh-source' then
      -- This path is callable only by the private runtime after a direct fetch.
      -- Existing tracked RPC refuses removal, overlap, and unreviewed seeds.
      if payload->>'s' is null then raise exception 'source required' using errcode='22023'; end if;
      result:=brief.refresh_group_timetable_tracked(o,g,w,payload->'entries',payload->>'s','direct');
    when 'timetable-provenance' then
      result:=brief.timetable_last_provenance(o,g,w);
    when 'import-timetable' then
      -- A human-reviewed replacement must carry the revision observed at preview.
      -- Manual import uses the original explicit manual provenance path.
      perform brief.timetable_revision(o,g,w);
      result:=brief.import_group_timetable_tracked(o,g,w,payload->'entries',
        payload->>'expected',payload->>'s');
  end case;
  perform set_config('request.jwt.claim.sub',coalesce(previous_subject,''),true);
  return result;
end $fn$;
revoke all on function brief.neon_timetable(uuid,uuid,uuid,text,jsonb) from public,authenticated;
commit;
